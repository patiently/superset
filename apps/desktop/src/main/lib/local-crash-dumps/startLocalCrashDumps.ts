interface StartLocalCrashDumpsParams {
	crashReporter: { start(options: { uploadToServer: boolean }): void };
	isPackaged: boolean;
	sentryInitialized: boolean;
}

export function startLocalCrashDumps(_params: StartLocalCrashDumpsParams) {}
