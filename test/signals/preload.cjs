// Applications using this opt-in own the watcher for the lifetime of the Go runtime.
if (process.platform === 'linux') process.on('SIGCHLD', () => {})
