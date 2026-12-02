import { cleanNul, type IdEnv } from "./env.ts";

export interface LightworkUser {
	id: string;
	email: string | null;
	emailVerified: boolean;
	name: string;
	picture: string | null;
}

interface RawUserRow {
	id: string;
	email: string | null;
	email_verified: number;
	name: string;
	picture: string | null;
}

function fromRow(row: RawUserRow): LightworkUser {
	return {
		id: row.id,
		email: row.email,
		emailVerified: row.email_verified === 1,
		name: row.name,
		picture: row.picture,
	};
}

export async function getUserById(env: IdEnv, userId: string): Promise<LightworkUser | null> {
	const row = await env.DB.prepare(
		"SELECT id, email, email_verified, name, picture FROM users WHERE id = ?",
	)
		.bind(userId)
		.first<RawUserRow>();
	return row ? fromRow(row) : null;
}

export interface UpsertIdentityInput {
	provider: string;
	subject: string;
	email: string | null;
	emailVerified: boolean;
	name: string;
	picture: string | null;
}

/**
 * Resolves an upstream `(provider, subject)` identity to a canonical Lightwork user
 * (36-char lowercase UUIDv4 `sub`). Auto-links across upstream providers ONLY when
 * both the incoming email AND the existing Lightwork user email are verified.
 */
export async function findOrCreateLightworkUser(
	env: IdEnv,
	input: UpsertIdentityInput,
	now = Date.now(),
): Promise<LightworkUser> {
	const cleanEmail = input.email ? cleanNul(input.email.trim().toLowerCase()) || null : null;
	const verifiedInt = cleanEmail && input.emailVerified ? 1 : 0;
	const cleanName =
		cleanNul(input.name.trim()) ||
		(cleanEmail ? (cleanEmail.split("@")[0] ?? "Lightwork User") : "Lightwork User");
	const cleanPicture = input.picture ? cleanNul(input.picture.trim()) || null : null;

	const existing = await env.DB.prepare(
		`SELECT u.id, u.email, u.email_verified, u.name, u.picture
		 FROM users u
		 JOIN identities i ON i.user_id = u.id
		 WHERE i.provider = ? AND i.subject = ?`,
	)
		.bind(input.provider, input.subject)
		.first<RawUserRow>();

	if (existing) {
		const nextEmail =
			verifiedInt === 1
				? cleanEmail
				: existing.email_verified === 1
					? existing.email
					: (cleanEmail ?? existing.email);
		const nextVerified = existing.email_verified === 1 || verifiedInt === 1 ? 1 : 0;
		const nextName = existing.name || cleanName;
		const nextPicture = existing.picture ?? cleanPicture;

		if (
			nextEmail !== existing.email ||
			nextVerified !== existing.email_verified ||
			nextName !== existing.name ||
			nextPicture !== existing.picture
		) {
			await env.DB.prepare(
				`UPDATE users
				 SET email = ?, email_verified = ?, name = ?, picture = ?, updated_at = ?
				 WHERE id = ?`,
			)
				.bind(nextEmail, nextVerified, nextName, nextPicture, now, existing.id)
				.run();
		}
		return {
			id: existing.id,
			email: nextEmail,
			emailVerified: nextVerified === 1,
			name: nextName,
			picture: nextPicture,
		};
	}

	// Strictly verified-email-only cross-provider linking.
	if (cleanEmail && verifiedInt === 1) {
		const byVerifiedEmail = await env.DB.prepare(
			`SELECT id, email, email_verified, name, picture
			 FROM users
			 WHERE lower(email) = ? AND email_verified = 1
			 LIMIT 1`,
		)
			.bind(cleanEmail)
			.first<RawUserRow>();

		if (byVerifiedEmail) {
			await env.DB.prepare(
				`INSERT OR IGNORE INTO identities
				   (provider, subject, user_id, email, email_verified, created_at)
				 VALUES (?, ?, ?, ?, 1, ?)`,
			)
				.bind(input.provider, input.subject, byVerifiedEmail.id, cleanEmail, now)
				.run();
			return fromRow(byVerifiedEmail);
		}
	}

	const userId = crypto.randomUUID().toLowerCase();
	await env.DB.prepare(
		`INSERT INTO users (id, email, email_verified, name, picture, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
	)
		.bind(userId, cleanEmail, verifiedInt, cleanName, cleanPicture, now, now)
		.run();

	const identRes = await env.DB.prepare(
		`INSERT OR IGNORE INTO identities
		   (provider, subject, user_id, email, email_verified, created_at)
		 VALUES (?, ?, ?, ?, ?, ?)`,
	)
		.bind(input.provider, input.subject, userId, cleanEmail, verifiedInt, now)
		.run();

	if ((identRes.meta.changes ?? 0) === 0) {
		await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(userId).run();
		const raced = await env.DB.prepare(
			`SELECT u.id, u.email, u.email_verified, u.name, u.picture
			 FROM users u
			 JOIN identities i ON i.user_id = u.id
			 WHERE i.provider = ? AND i.subject = ?`,
		)
			.bind(input.provider, input.subject)
			.first<RawUserRow>();
		if (!raced) {
			throw new Error("identity lookup failed after concurrent sign-in");
		}
		return fromRow(raced);
	}

	return {
		id: userId,
		email: cleanEmail,
		emailVerified: verifiedInt === 1,
		name: cleanName,
		picture: cleanPicture,
	};
}
