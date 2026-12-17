interface StartLocalCrashDumpsParams {
	crashReporter: { start(options: { uploadToServer: boolean }): void };
	isPackaged: boolean;
	sentryInitialized: boolean;
}

export function startLocalCrashDumps({
	crashReporter,
	isPackaged,
	sentryInitialized,
}: StartLocalCrashDumpsParams) {
	if (!isPackaged || sentryInitialized) return;
	crashReporter.start({ uploadToServer: false });
}
