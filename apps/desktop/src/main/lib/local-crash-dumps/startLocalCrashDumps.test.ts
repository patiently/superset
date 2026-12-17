import { describe, expect, mock, test } from "bun:test";
import { startLocalCrashDumps } from "./startLocalCrashDumps";

function run(isPackaged: boolean, sentryInitialized: boolean) {
	const start = mock((_options: { uploadToServer: boolean }) => {});
	startLocalCrashDumps({
		crashReporter: { start },
		isPackaged,
		sentryInitialized,
	});
	return start;
}

describe("startLocalCrashDumps", () => {
	test("starts a local-only crash reporter when packaged and Sentry is off", () => {
		const start = run(true, false);
		expect(start).toHaveBeenCalledTimes(1);
		expect(start).toHaveBeenCalledWith({ uploadToServer: false });
	});

	test("leaves the crash reporter to Sentry when Sentry initialised", () => {
		expect(run(true, true)).not.toHaveBeenCalled();
	});

	test("does nothing in development", () => {
		expect(run(false, false)).not.toHaveBeenCalled();
	});
});
