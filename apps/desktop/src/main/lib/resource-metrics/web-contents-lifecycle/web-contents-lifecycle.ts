import log from "electron-log/main";
import { isPaneViewContents, paneIdOfContents } from "../../browser/pane-views";
import { reduceUrl } from "../renderer-identity";

interface ContentsRecord {
	createdAt: number;
	type: string;
	pid?: number;
	url: string;
	paneId?: string;
}

const records = new WeakMap<Electron.WebContents, ContentsRecord>();

export function webContentsType(contents: Electron.WebContents): string {
	return isPaneViewContents(contents) ? "browserView" : contents.getType();
}

export function webContentsAgeS(
	contents: Electron.WebContents,
): number | undefined {
	const createdAt = records.get(contents)?.createdAt;
	if (createdAt === undefined) return undefined;
	return Math.round((Date.now() - createdAt) / 1000);
}

function remember(contents: Electron.WebContents, record: ContentsRecord) {
	record.paneId = paneIdOfContents(contents);
	if (record.paneId !== undefined) record.type = "browserView";
	if (contents.isDestroyed()) return;
	record.type = webContentsType(contents);
	record.pid = contents.getOSProcessId() || record.pid;
	record.url = reduceUrl(contents.getURL());
}

function logLine(id: number, { type, pid, url, paneId }: ContentsRecord) {
	return paneId ? { id, type, pid, url, paneId } : { id, type, pid, url };
}

/**
 * Logs each web contents' creation and destruction to main.log. A new
 * contents has no renderer pid, and a pane view no pane id, until it first
 * loads, so the created line waits for that load or for the destroy.
 */
export function trackWebContents(
	_event: Electron.Event,
	contents: Electron.WebContents,
): void {
	const { id } = contents;
	const record: ContentsRecord = {
		createdAt: Date.now(),
		type: contents.getType(),
		url: "",
	};
	records.set(contents, record);
	let createdLogged = false;
	const logCreated = () => {
		if (createdLogged) return;
		createdLogged = true;
		log.info("[web-contents] created", logLine(id, record));
	};
	const onLoad = () => {
		remember(contents, record);
		logCreated();
	};
	contents.on("did-navigate", onLoad);
	contents.once("did-fail-load", onLoad);
	contents.once("destroyed", () => {
		remember(contents, record);
		logCreated();
		log.info("[web-contents] destroyed", logLine(id, record));
	});
}
