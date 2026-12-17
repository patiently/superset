import { readdir, readlink, stat } from "node:fs/promises";

const SHM_PREFIX = "/dev/shm/";
const BYTES_PER_MB = 1024 * 1024;

/** Origin and path only: pane URLs can carry tokens in the query or hash. */
export function reduceUrl(url: string): string {
	if (!url) return "";
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return "invalid";
	}
	const { protocol, host, pathname } = parsed;
	if (host) return `${protocol}//${host}${pathname}`;
	if (protocol === "file:") return `file://${pathname}`;
	if (protocol === "about:") return `about:${pathname}`;
	return protocol;
}

export interface FdReader {
	readdir(dir: string): Promise<string[]>;
	readlink(fdPath: string): Promise<string>;
	stat(fdPath: string): Promise<{ size: number }>;
}

const procFdReader: FdReader = {
	readdir: (dir) => readdir(dir),
	readlink: (fdPath) => readlink(fdPath),
	stat: (fdPath) => stat(fdPath),
};

export interface ShmUsage {
	shmFds: number;
	shmMb: number;
}

/** A file open on several fds counts once toward `shmMb`. */
export async function readShmUsage(
	pid: number,
	reader: FdReader = procFdReader,
	platform: NodeJS.Platform = process.platform,
): Promise<ShmUsage | undefined> {
	if (platform !== "linux") return undefined;
	const fdDir = `/proc/${pid}/fd`;
	let fds: string[];
	try {
		fds = await reader.readdir(fdDir);
	} catch {
		return undefined;
	}
	const sizeByTarget = new Map<string, number>();
	let shmFds = 0;
	await Promise.all(
		fds.map(async (fd) => {
			const fdPath = `${fdDir}/${fd}`;
			const target = await reader.readlink(fdPath).catch(() => "");
			if (!target.startsWith(SHM_PREFIX)) return;
			shmFds++;
			if (sizeByTarget.has(target)) return;
			sizeByTarget.set(target, 0);
			const size = await reader.stat(fdPath).then(
				(stats) => stats.size,
				() => 0,
			);
			sizeByTarget.set(target, size);
		}),
	);
	let bytes = 0;
	for (const size of sizeByTarget.values()) bytes += size;
	return { shmFds, shmMb: Math.round(bytes / BYTES_PER_MB) };
}
