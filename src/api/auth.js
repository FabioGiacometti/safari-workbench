import { getAuthClient } from './supabaseServer.js'
import { unauthorized, forbidden } from './errors.js'

// Operators who may access privileged API routes.
// Adding an operator requires a code change and redeploy.
// This list is server-only — never exposed to the browser.
//
// fabiog.inbox+workbench-test@gmail.com is a dedicated test-operator account
// (created 2026-08-04) for automated/agent browser verification — it lets
// verification log in via the normal LoginForm with its own credentials
// instead of impersonating the real operator account via the service-role
// key. Credentials live in .env.local (WORKBENCH_TEST_OPERATOR_EMAIL /
// WORKBENCH_TEST_OPERATOR_PASSWORD), never printed or committed.
const OPERATOR_EMAILS = ['fabiog.inbox@gmail.com', 'ch3.5afar1+1@gmail.com', 'fabiog.inbox+workbench-test@gmail.com']

/**
 * Validates the Bearer token in the Authorization header against the Supabase
 * Auth server (real network call — not local JWT decode), then checks the
 * verified email against the operator allowlist.
 *
 * Returns the verified Supabase user object on success.
 * Calls res.status(...).json(...) and returns null on failure — caller must
 * check for null and return immediately.
 *
 * Actor identity comes exclusively from user.email returned here.
 * Never accept actor/created_by/published_by from the request body.
 */
export async function requireOperator(req, res) {
  const authHeader = req.headers['authorization'] ?? ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null

  if (!token) {
    unauthorized(res, 'missing_token')
    return null
  }

  const authClient = getAuthClient()
  const { data: { user }, error } = await authClient.auth.getUser(token)

  if (error || !user) {
    unauthorized(res, 'invalid_token')
    return null
  }

  if (!OPERATOR_EMAILS.includes(user.email)) {
    forbidden(res, 'not_authorized')
    return null
  }

  return user
}
