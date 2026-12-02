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
 * Resolves an upstream `(provider, subject)` identity strictly by exact pair to a
 * canonical Lightwork user (36-char lowercase UUIDv4 `sub`).
 *
 * Security invariants:
 * - Never auto-merges or auto-links across distinct upstream providers by email.
 *   Attaching a second provider requires an explicit authenticated link flow.
 * - Never retains stale `email_verified = true` when a provider stops asserting it.
 * - Re-reads the winning `(provider, subject)` row after `INSERT OR IGNORE` so
 *   concurrent first-time sign-ins always converge on the single persisted `sub`.
 */
export async function findOrCreateLightworkUser(
	env: IdEnv,
	input: UpsertIdentityInput,
	now = Date.now(),
): Promise<LightworkUser> {
	const cleanEmail = input.email ? cleanNul(input.email.trim().toLowerCase()) || null : null;
	const verifiedInt = cleanEmail && input.emailVerified === true ? 1 : 0;
	const incomingName = cleanNul(input.name.trim());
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
		// Atomically update both identities and users with the upstream provider's
		// current email verification truth so concurrent callbacks cannot leave stale state.
		const [, , readResult] = await env.DB.batch([
			env.DB.prepare(
				`UPDATE identities
				 SET email = ?, email_verified = ?
				 WHERE provider = ? AND subject = ?`,
			).bind(cleanEmail, verifiedInt, input.provider, input.subject),
			env.DB.prepare(
				`UPDATE users
				 SET email = ?, email_verified = ?,
				     name = COALESCE(NULLIF(?, ''), NULLIF(name, ''), 'Lightwork User'),
				     picture = COALESCE(?, picture),
				     updated_at = ?
				 WHERE id = ?`,
			).bind(cleanEmail, verifiedInt, incomingName, cleanPicture, now, existing.id),
			env.DB.prepare(
				"SELECT id, email, email_verified, name, picture FROM users WHERE id = ?",
			).bind(existing.id),
		]);

		const updated = (readResult?.results as RawUserRow[] | undefined)?.[0];
		if (!updated) {
			throw new Error("user lookup failed after identity update");
		}
		return fromRow(updated);
	}

	const fallbackName =
		incomingName ||
		(cleanEmail ? (cleanEmail.split("@")[0] ?? "Lightwork User") : "Lightwork User");
	const candidateUserId = crypto.randomUUID().toLowerCase();

	await env.DB.prepare(
		`INSERT INTO users (id, email, email_verified, name, picture, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
	)
		.bind(candidateUserId, cleanEmail, verifiedInt, fallbackName, cleanPicture, now, now)
		.run();

	await env.DB.prepare(
		`INSERT OR IGNORE INTO identities
		   (provider, subject, user_id, email, email_verified, created_at)
		 VALUES (?, ?, ?, ?, ?, ?)`,
	)
		.bind(input.provider, input.subject, candidateUserId, cleanEmail, verifiedInt, now)
		.run();

	// Always re-read the winning `(provider, subject)` binding from D1.
	const winning = await env.DB.prepare(
		`SELECT u.id, u.email, u.email_verified, u.name, u.picture
		 FROM users u
		 JOIN identities i ON i.user_id = u.id
		 WHERE i.provider = ? AND i.subject = ?`,
	)
		.bind(input.provider, input.subject)
		.first<RawUserRow>();

	if (!winning) {
		await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(candidateUserId).run();
		throw new Error("identity lookup failed after sign-in");
	}

	if (winning.id !== candidateUserId) {
		await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(candidateUserId).run();
	}

	return fromRow(winning);
}
