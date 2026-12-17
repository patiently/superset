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

interface ShmFd {
	target: string;
	size: number;
}

function isClosedFd(error: unknown): boolean {
	return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

async function readShmFd(
	reader: FdReader,
	fdPath: string,
): Promise<ShmFd | null> {
	try {
		const target = await reader.readlink(fdPath);
		if (!target.startsWith(SHM_PREFIX)) return null;
		const { size } = await reader.stat(fdPath);
		return { target, size };
	} catch (error) {
		if (isClosedFd(error)) return null;
		throw error;
	}
}

/**
 * An fd closed during the read is skipped; any other failed read omits the
 * usage. A file open on several fds counts once toward `shmMb`.
 */
export async function readShmUsage(
	pid: number,
	reader: FdReader = procFdReader,
	platform: NodeJS.Platform = process.platform,
): Promise<ShmUsage | undefined> {
	if (platform !== "linux") return undefined;
	const fdDir = `/proc/${pid}/fd`;
	let shmFds: ShmFd[];
	try {
		const fds = await reader.readdir(fdDir);
		const read = await Promise.all(
			fds.map((fd) => readShmFd(reader, `${fdDir}/${fd}`)),
		);
		shmFds = read.filter((fd) => fd !== null);
	} catch {
		return undefined;
	}
	const sizeByTarget = new Map<string, number>();
	for (const { target, size } of shmFds) sizeByTarget.set(target, size);
	let bytes = 0;
	for (const size of sizeByTarget.values()) bytes += size;
	return { shmFds: shmFds.length, shmMb: Math.round(bytes / BYTES_PER_MB) };
}
