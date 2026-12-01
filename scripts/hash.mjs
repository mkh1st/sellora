import { pbkdf2Sync, randomBytes } from 'node:crypto'

const password = process.argv[2]
if (!password) {
  console.error('Usage: node scripts/hash.mjs <development-password>')
  process.exit(1)
}

const salt = randomBytes(16)
const hash = pbkdf2Sync(password, salt, 100_000, 32, 'sha256')
console.log(`pbkdf2$sha256$100000$${salt.toString('base64')}$${hash.toString('base64')}`)
