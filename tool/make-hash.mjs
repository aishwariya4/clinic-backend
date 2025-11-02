// backend/tools/make-hash.mjs
import bcrypt from "bcrypt";

const pwd = process.argv[2];
if (!pwd) {
  console.error("Usage: node backend/tools/make-hash.mjs <password>");
  process.exit(1);
}

const saltRounds = 10; // matches your backend
const hash = await bcrypt.hash(pwd, saltRounds);
console.log(hash);
