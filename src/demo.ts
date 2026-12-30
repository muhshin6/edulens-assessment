import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "./app.js";
import { Store } from "./db.js";


const port = Number(process.env.PORT ?? 5000);

const mongo = await MongoMemoryServer.create();
const store = new Store();
await store.connect(mongo.getUri("edulens"));

createApp({ store }).listen(port, () => {
  console.log(`EduLens profile API (DEMO, in-memory MongoDB) on ${port}`);
  console.log("Data resets when this stops. For Atlas/local MongoDB use: npm start");
  console.log(
    'Try: curl -X POST http://localhost:' +
      port +
      '/students/demo-1/updates -H "Content-Type: application/json" ' +
      '-d \'{"note":"I joined the biology club and I am learning TypeScript."}\'',
  );
});
