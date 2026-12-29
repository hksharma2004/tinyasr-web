import { startPage } from "../browser/server.mjs";

const { origin } = await startPage({ isolated: true, port: 4173, home: "test/try/index.html" });
console.log(`${origin}\nAndroid over USB: run "adb reverse tcp:4173 tcp:4173", then open the same address on the phone.`);
