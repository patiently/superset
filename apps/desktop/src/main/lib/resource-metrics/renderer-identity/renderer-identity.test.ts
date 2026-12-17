import { describe, expect, it } from "bun:test";
import { type FdReader, readShmUsage, reduceUrl } from "./renderer-identity";

describe("reduceUrl", () => {
	it.each([
		[
			"https://app.example.com:8443/path/page?token=secret#frag",
			"https://app.example.com:8443/path/page",
		],
		["https://user:pass@example.com/a?b=c", "https://example.com/a"],
		["http://localhost:3000/#/route?x=1", "http://localhost:3000/"],
		["about:blank", "about:blank"],
		["about:blank?x=1#y", "about:blank"],
		["file:///opt/app/index.html?boot=1", "file:///opt/app/index.html"],
		["data:text/html,<p>token=secret</p>", "data:"],
		["not a url?token=secret", "invalid"],
		["", ""],
	])("reduces %p to %p", (url, expected) => {
		expect(reduceUrl(url)).toBe(expected);
	});
});

function fsError(code: string): NodeJS.ErrnoException {
	return Object.assign(new Error(code), { code });
}

function fakeReader(
	links: Record<string, string | NodeJS.ErrnoException>,
	sizes: Record<string, number>,
): FdReader {
	return {
		readdir: async () => Object.keys(links),
		readlink: async (fdPath) => {
			const target = links[fdPath.split("/").pop() ?? ""];
			if (target === undefined) throw fsError("ENOENT");
			if (target instanceof Error) throw target;
			return target;
		},
		stat: async (fdPath) => {
			const target = links[fdPath.split("/").pop() ?? ""];
			const size = typeof target === "string" ? sizes[target] : undefined;
			if (size === undefined) throw fsError("ENOENT");
			return { size };
		},
	};
}

const MB = 1024 * 1024;

describe("readShmUsage", () => {
	it("counts /dev/shm fds and sums each file's size once", async () => {
		const reader = fakeReader(
			{
				"0": "/dev/null",
				"1": "pipe:[123]",
				"5": "/dev/shm/.org.chromium.Chromium.a (deleted)",
				"6": "/dev/shm/.org.chromium.Chromium.b (deleted)",
				"7": "/dev/shm/.org.chromium.Chromium.a (deleted)",
				"8": "/memfd:shm (deleted)",
				"9": fsError("ENOENT"),
				"10": "/dev/shm/.org.chromium.Chromium.closed (deleted)",
			},
			{
				"/dev/shm/.org.chromium.Chromium.a (deleted)": 2 * MB,
				"/dev/shm/.org.chromium.Chromium.b (deleted)": 4 * MB,
			},
		);
		expect(await readShmUsage(42, reader, "linux")).toEqual({
			shmFds: 3,
			shmMb: 6,
		});
	});

	it("omits the usage off Linux and when a read fails", async () => {
		const failing: FdReader = {
			readdir: async () => {
				throw fsError("EACCES");
			},
			readlink: async () => "",
			stat: async () => ({ size: 0 }),
		};
		expect(await readShmUsage(42, failing, "linux")).toBeUndefined();
		const deniedLink = fakeReader({ "3": fsError("EACCES") }, {});
		expect(await readShmUsage(42, deniedLink, "linux")).toBeUndefined();
		expect(
			await readShmUsage(42, fakeReader({}, {}), "darwin"),
		).toBeUndefined();
	});
});
