import { spawn } from 'node:child_process';

/** Opens a file with the program the system chooses for it. Never throws. */
export function openFile(path: string): void {
  // No shell on any system, so nothing in the path is read as a command. explorer.exe opens a file as a double click does.
  const cmd = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  try {
    const child = spawn(cmd, [path], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // no program to open it: the path was printed
  }
}

/** Whether a person can be shown a browser here: a terminal, and not a CI run. */
export function canOpen(tty: boolean, env: NodeJS.ProcessEnv): boolean {
  return tty && !(env.CI !== undefined && env.CI !== '' && env.CI !== 'false' && env.CI !== '0');
}
