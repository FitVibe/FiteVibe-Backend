/**
 * Create an admin account, or promote an existing user to admin.
 * Public sign-up refuses account_type "admin", so this is the way to add one.
 *
 *   npm run admin:create -- --username admin --email admin@example.com [--password ...] [--first FitVibe --last Admin]
 *   npm run admin:create -- --promote <username>
 *   npm run admin:create -- --list
 *
 * Without --password a strong one is generated and printed once.
 */
import crypto from 'crypto';
import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import 'dotenv/config';
import User from '../infrastructure/database/models/userModel';

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27018/fitvibe';

function arg(name: string): string | undefined {
    const i = process.argv.indexOf(`--${name}`);
    return i !== -1 ? process.argv[i + 1] : undefined;
}
const has = (name: string) => process.argv.includes(`--${name}`);

async function main() {
    await mongoose.connect(MONGO_URI);

    if (has('list')) {
        const admins = await User.find({ account_type: 'admin' }).select('username email first_name last_name');
        console.log(admins.length ? admins.map((a) => `- ${a.username} <${a.email}>`).join('\n') : 'No admin accounts.');
        return;
    }

    const promote = arg('promote');
    if (promote) {
        const user = await User.findOne({ username: promote });
        if (!user) throw new Error(`No user with username "${promote}".`);
        user.account_type = 'admin';
        await user.save();
        console.log(`"${promote}" is now an admin. They sign in with their existing password.`);
        return;
    }

    const username = arg('username') ?? 'admin';
    const email = arg('email') ?? 'admin@fitvibe.local';
    const generated = !arg('password');
    const password = arg('password') ?? crypto.randomBytes(12).toString('base64url');
    if (password.length < 6) throw new Error('Use a password of at least 6 characters.');

    const clash = await User.findOne({ $or: [{ username }, { email }] }).select('username email account_type');
    if (clash) {
        throw new Error(
            `A user already uses that ${clash.username === username ? 'username' : 'email'} ` +
            `("${clash.username}", ${clash.account_type}). Pick another, or run with --promote ${clash.username}.`,
        );
    }

    await User.create({
        username,
        email,
        password: await bcrypt.hash(password, await bcrypt.genSalt()),
        account_type: 'admin',
        first_name: arg('first') ?? 'FitVibe',
        last_name: arg('last') ?? 'Admin',
        age: Number(arg('age') ?? 30),
        gender: arg('gender') === 'Female' ? 'Female' : 'Male',
        email_verified: true,
    });

    console.log(`Admin created.\n  username: ${username}\n  email:    ${email}`);
    if (generated) console.log(`  password: ${password}   <- shown once; sign in and keep it safe`);
}

main()
    .catch((err) => {
        console.error(`Could not create the admin: ${err.message}`);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
