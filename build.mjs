import { build as esbuild } from "esbuild";
import { nodeFileTrace } from "@vercel/nft";
import {
	glob,
	mkdir,
	rm,
	writeFile,
	copyFile,
	symlink,
	lstat,
	readlink,
	readdir,
	access,
} from "node:fs/promises";
import { constants as FS } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const OUTPUT = path.join(ROOT, ".vercel/output");
const FUNCTIONS_DIR = path.join(OUTPUT, "functions");
const NODE_VERSION = "nodejs24.x";

async function findRoutes() {
	const routes = [];
	for await (const file of glob("src/api/**/*.ts")) {
		if (file.endsWith(".d.ts")) continue;
		routes.push(file);
	}
	return routes;
}

function routeToFuncDir(route) {
	const rel = route.replace(/^src\//, "").replace(/\.ts$/, "");
	return path.join(FUNCTIONS_DIR, `${rel}.func`);
}

async function copyEntry(srcAbs, destAbs) {
	await mkdir(path.dirname(destAbs), { recursive: true });
	const stat = await lstat(srcAbs);
	if (stat.isSymbolicLink()) {
		const target = await readlink(srcAbs);
		await symlink(target, destAbs).catch(async (err) => {
			if (err.code !== "EEXIST") throw err;
		});
	} else if (stat.isFile()) {
		await copyFile(srcAbs, destAbs);
	}
}

/**
 * pnpm places peer-dep symlinks alongside each package in the store
 * (e.g. node_modules/.pnpm/drizzle-orm@.../node_modules/pg -> ../../pg@.../node_modules/pg).
 * nft returns real file paths so those symlinks aren't in fileList, but Node's
 * resolver needs them. After copying files we walk the source .pnpm/<pkg>/node_modules
 * directories and recreate any symlinks whose target now exists in the function dir.
 */
async function replicatePnpmSymlinks(funcDir) {
	const sourcePnpm = path.join(ROOT, "node_modules/.pnpm");
	const destPnpm = path.join(funcDir, "node_modules/.pnpm");
	const exists = async (p) =>
		access(p, FS.F_OK).then(
			() => true,
			() => false,
		);
	if (!(await exists(destPnpm))) return;

	for (const pkgVer of await readdir(destPnpm)) {
		const sourceModules = path.join(sourcePnpm, pkgVer, "node_modules");
		const destModules = path.join(destPnpm, pkgVer, "node_modules");
		if (!(await exists(sourceModules))) continue;

		for (const name of await readdir(sourceModules)) {
			const sourceEntry = path.join(sourceModules, name);
			const destEntry = path.join(destModules, name);
			const stat = await lstat(sourceEntry);
			if (!stat.isSymbolicLink()) continue;
			if (await exists(destEntry)) continue;

			const target = await readlink(sourceEntry);
			const resolvedTarget = path.resolve(path.dirname(sourceEntry), target);
			const targetInDest = path.join(
				destPnpm,
				path.relative(sourcePnpm, resolvedTarget),
			);
			if (!(await exists(targetInDest))) continue;

			await mkdir(path.dirname(destEntry), { recursive: true });
			await symlink(target, destEntry).catch((err) => {
				if (err.code !== "EEXIST") throw err;
			});
		}
	}
}

// ESM wrapper (.mjs). @vercel/otel v2 is ESM-only, so we can't require() it
// from CJS. The wrapper statically imports OTel setup, calls registerOTel
// (which calls PgInstrumentation.enable() → installs require-in-the-middle
// hooks on Node's CJS loader), then DYNAMIC-imports the CJS route bundle.
// The dynamic import is the load-bearing step: by the time the route bundle
// is loaded, RITM is armed, so the bundle's internal require('pg') (via
// drizzle) fires the PG matcher and patches Client.prototype.query before
// any query is issued.
//
// ESM/CJS interop: dynamic-importing a .cjs file returns a namespace whose
// `default` is module.exports. esbuild also emits a `0 && (module.exports
// = {...})` annotation that Node's cjs-module-lexer picks up to expose
// named exports directly on the namespace too. We coalesce defensively.
const WRAPPER_SOURCE = `import { registerOTel } from "@vercel/otel";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import {
  ConsoleSpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-node";

registerOTel({
  serviceName: process.env.OTEL_SERVICE_NAME ?? "esbuild-otel-repro",
  attributes: {
    "deployment.environment.name":
      process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development",
  },
  instrumentations: [new PgInstrumentation()],
  spanProcessors: [new SimpleSpanProcessor(new ConsoleSpanExporter())],
});

const m = await import("./_impl.cjs");
const route = m.default ?? m;
export const GET = route.GET;
export const POST = route.POST;
export const PUT = route.PUT;
export const PATCH = route.PATCH;
export const DELETE = route.DELETE;
export const HEAD = route.HEAD;
export const OPTIONS = route.OPTIONS;
export default route.default ?? route;
`;

async function buildRoute(route) {
	const funcDir = routeToFuncDir(route);
	await rm(funcDir, { recursive: true, force: true });
	await mkdir(funcDir, { recursive: true });

	const impl = path.join(funcDir, "_impl.cjs");
	const wrapper = path.join(funcDir, "index.mjs");

	await esbuild({
		entryPoints: [route],
		bundle: true,
		platform: "node",
		format: "cjs",
		target: "node22",
		outfile: impl,
		packages: "external",
		logLevel: "info",
	});

	// Write the wrapper BEFORE tracing so nft sees its imports
	// (`@vercel/otel`, `@opentelemetry/instrumentation-pg`,
	// `@opentelemetry/instrumentation`) and pulls them into the closure.
	await writeFile(wrapper, WRAPPER_SOURCE);

	const { fileList, warnings } = await nodeFileTrace([impl, wrapper], {
		base: ROOT,
		processCwd: ROOT,
	});

	if (warnings.size) {
		for (const w of warnings) console.warn("nft warning:", w.message ?? w);
	}

	for (const rel of fileList) {
		const abs = path.join(ROOT, rel);
		if (abs.startsWith(funcDir)) continue; // skip the wrapper + impl
		const dest = path.join(funcDir, rel);
		await copyEntry(abs, dest);
	}

	await replicatePnpmSymlinks(funcDir);

	// Override the package.json nft copies from the project root, which
	// declares `"type": "module"`. We emit CJS bundles, so we need Node to
	// treat .js files in this function dir as CommonJS.
	await writeFile(
		path.join(funcDir, "package.json"),
		JSON.stringify({ type: "commonjs" }, null, 2),
	);

	await writeFile(
		path.join(funcDir, ".vc-config.json"),
		JSON.stringify(
			{
				runtime: NODE_VERSION,
				handler: "index.mjs",
				launcherType: "Nodejs",
				shouldAddHelpers: true,
				maxDuration: 60,
			},
			null,
			2,
		),
	);

	console.log(
		`✓ built ${route} → ${path.relative(ROOT, funcDir)} (${fileList.size} files)`,
	);
}

async function writeConfig() {
	await mkdir(OUTPUT, { recursive: true });
	await writeFile(
		path.join(OUTPUT, "config.json"),
		JSON.stringify({ version: 3 }, null, 2),
	);
}

async function main() {
	await rm(OUTPUT, { recursive: true, force: true });
	const routes = await findRoutes();
	console.log(`found ${routes.length} route(s):`, routes);
	for (const route of routes) {
		await buildRoute(route);
	}
	await writeConfig();
	console.log("\nbuild output ready at .vercel/output");
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
