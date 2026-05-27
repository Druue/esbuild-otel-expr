import { createServer } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

const FUNC = path.resolve(
	process.cwd(),
	".vercel/output/functions/api/db.func/index.mjs",
);

const mod = await import(pathToFileURL(FUNC).href);

const PORT = Number(process.env.PORT ?? 3000);

const server = createServer(async (req, res) => {
	const handler = mod[req.method ?? "GET"];
	if (!handler) {
		res.statusCode = 405;
		res.end("method not allowed");
		return;
	}

	const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
	const webReq = new Request(url, { method: req.method });

	try {
		const webRes = await handler(webReq);
		res.statusCode = webRes.status;
		webRes.headers.forEach((v, k) => res.setHeader(k, v));
		const body = await webRes.text();
		res.end(body);
	} catch (err) {
		res.statusCode = 500;
		res.end(String(err));
	}
});

server.listen(PORT, () => {
	console.log(`listening on http://localhost:${PORT}`);
});
