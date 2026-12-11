// `npm run dev`: the API server (port 8787, embedded Postgres) + the Expo dev server, together.
// Press w for the web, i for the iOS simulator, a for Android, or scan the QR code with Expo Go.
import { spawn } from 'node:child_process';

const apiPort = process.env.API_PORT || '8787';
const kids = [
  spawn('npx', ['tsx', 'watch', 'server/index.ts'], { stdio: 'inherit', env: { ...process.env, PORT: apiPort } }),
  spawn('npx', ['expo', 'start', ...process.argv.slice(2)], {
    stdio: 'inherit',
    // The web app in the browser talks to localhost; phones on your Wi-Fi find the API through Expo's host address.
    env: { ...process.env, EXPO_PUBLIC_DEV_API_PORT: apiPort },
  }),
];
const stop = () => { kids.forEach((k) => k.kill('SIGINT')); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
kids.forEach((k) => k.on('exit', (code) => { if (code) stop(); }));
