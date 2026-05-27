import { build as esbuild } from "esbuild";
import { glob, mkdir, rm, writeFile } from "node:fs/promises";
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

async function buildRoute(route) {
	const funcDir = routeToFuncDir(route);
	await rm(funcDir, { recursive: true, force: true });
	await mkdir(funcDir, { recursive: true });

	const out = path.join(funcDir, "index.mjs");

	await esbuild({
		entryPoints: [route],
		bundle: true,
		platform: "node",
		format: "esm",
		target: "node22",
		outfile: out,
		packages: "external",
		logLevel: "info",
	});

	await writeFile(
		path.join(funcDir, "package.json"),
		JSON.stringify({ type: "module" }, null, 2),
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

	console.log(`built ${route} -> ${path.relative(ROOT, funcDir)}`);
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
