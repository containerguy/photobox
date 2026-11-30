'use strict';
// Creates the hash for the emergency admin: npm run hash-password
const readline = require('readline');
const { hashPassword } = require('../auth');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.question('Emergency password (at least 12 characters): ', (pw) => {
  rl.close();
  if (pw.length < 12) { console.error('Too short.'); process.exit(1); }
  console.log('\nPut this into config.json under emergencyAdmin:\n');
  console.log(JSON.stringify({ emergencyAdmin: { enabled: true, passwordHash: hashPassword(pw) } }, null, 2));
});
