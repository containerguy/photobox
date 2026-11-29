'use strict';
// Erzeugt den Hash für den Notfall-Admin: npm run hash-password
const readline = require('readline');
const { hashPassword } = require('../auth');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.question('Notfall-Passwort (mind. 12 Zeichen): ', (pw) => {
  rl.close();
  if (pw.length < 12) { console.error('Zu kurz.'); process.exit(1); }
  console.log('\nIn config.json unter emergencyAdmin eintragen:\n');
  console.log(JSON.stringify({ emergencyAdmin: { enabled: true, passwordHash: hashPassword(pw) } }, null, 2));
});
