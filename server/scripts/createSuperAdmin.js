// Operator script to create a local super_admin account directly in MongoDB.
//
// Super-admin accounts have no registration endpoint by design; they are
// inserted into `users` with a bcrypt passwordHash, role: "super_admin",
// status: "active", and version: 1.
//
// Run from server/:
//   npm run create:superadmin -- --email superadmin@gamehub.local --username superadminlocal          (dry run)
//   npm run create:superadmin -- --email superadmin@gamehub.local --username superadminlocal --yes    (apply)
//
// Optional flags: --password <pw> (random strong password generated if omitted),
// --display-name <name>, --force (allow creating even if another super_admin exists).
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { MongoClient } from "mongodb";
import { validateEnv, env } from "../src/config/env.js";

validateEnv();

function argValue(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 ? String(process.argv[index + 1] || "") : "";
}

function generatePassword(length = 16) {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnopqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%^&*_-+=";
  const all = upper + lower + digits + symbols;
  const chars = [
    upper[crypto.randomInt(upper.length)],
    lower[crypto.randomInt(lower.length)],
    digits[crypto.randomInt(digits.length)],
    symbols[crypto.randomInt(symbols.length)],
  ];
  while (chars.length < length) {
    chars.push(all[crypto.randomInt(all.length)]);
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

async function main() {
  const email = (argValue("email") || "superadmin@gamehub.local").trim().toLowerCase();
  const username = (argValue("username") || "superadminlocal").trim().toLowerCase();
  const displayName = (argValue("display-name") || "Super Admin").trim() || "Super Admin";
  const suppliedPassword = argValue("password");
  const apply = process.argv.includes("--yes");
  const force = process.argv.includes("--force");

  if (!email || !email.includes("@")) {
    throw new Error("a valid --email is required");
  }

  const client = new MongoClient(env.MONGODB_URI);
  await client.connect();
  try {
    const db = client.db(env.MONGODB_DB);
    const users = db.collection("users");

    console.log(`[create-superadmin] database: ${env.MONGODB_DB}`);

    const byEmail = await users.findOne({ email }, { projection: { passwordHash: 0 } });
    if (byEmail) {
      console.log(
        `[create-superadmin] user with email ${email} already exists (role=${byEmail.role}, status=${byEmail.status})`
      );
      process.exitCode = 1;
      return;
    }

    if (username) {
      const byUsername = await users.findOne({ username }, { projection: { passwordHash: 0 } });
      if (byUsername) {
        console.log(
          `[create-superadmin] user with username ${username} already exists (role=${byUsername.role}, status=${byUsername.status})`
        );
        process.exitCode = 1;
        return;
      }
    }

    const existingSuper = await users.findOne(
      { role: "super_admin" },
      { projection: { passwordHash: 0 } }
    );
    if (existingSuper && !force) {
      console.log(
        `[create-superadmin] super_admin already exists: email=${existingSuper.email || "-"} username=${existingSuper.username || "-"} status=${existingSuper.status}`
      );
      console.log("[create-superadmin] re-run with --force to create an additional super_admin.");
      return;
    }

    console.log(
      `[create-superadmin] target: email=${email} username=${username || "(none)"} displayName="${displayName}"`
    );

    if (!apply) {
      console.log("[create-superadmin] dry run — re-run with --yes to insert into users.");
      return;
    }

    const password = suppliedPassword || generatePassword(16);
    const passwordHash = await bcrypt.hash(password, 10);
    const doc = {
      email,
      ...(username ? { username } : {}),
      displayName,
      passwordHash,
      role: "super_admin",
      status: "active",
      version: 1,
      tokenVersion: 0,
      createdAt: new Date(),
    };

    const res = await users.insertOne(doc);
    try {
      await db.collection("activityLogs").insertOne({
        actorId: "system",
        action: "super_admin_created",
        target: String(res.insertedId),
        meta: {
          method: "operator-script",
          email,
          username: username || null,
        },
        at: new Date(),
      });
    } catch {
      // Best-effort audit entry.
    }

    console.log(`[create-superadmin] created id=${String(res.insertedId)}`);
    console.log(`[create-superadmin] email: ${email}`);
    if (username) console.log(`[create-superadmin] username: ${username}`);
    console.log(`[create-superadmin] password: ${password}`);
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("[create-superadmin] error:", err.message);
  process.exitCode = 1;
});
