const { createApp } = require('../../api/dist/main.js');

async function main() {
  const app = await createApp(':memory:');
  app.enableShutdownHooks();
  await app.listen(Number(process.env.MEDSPREAD_API_PORT), '127.0.0.1');
}

void main();
