/**
 * Who may hold a session. Checked at sign-in and on every request
 * (deserializeUser), so suspending an account or rejecting a coach
 * also ends sessions that are already open.
 */
export type AccessBlockCode = 'account_suspended' | 'coach_pending' | 'coach_rejected';

export interface AccessBlock {
    code: AccessBlockCode;
    message: string;
}

export function accountAccessBlock(user: { account_type?: string; accountStatus?: string; coachApproval?: string }): AccessBlock | null {
    if (user.accountStatus === 'suspended') {
        return { code: 'account_suspended', message: 'This account is suspended.' };
    }
    // Coaches without a value predate the approval step and stay approved.
    if (user.account_type === 'coach' && user.coachApproval === 'pending') {
        return { code: 'coach_pending', message: 'This coach account is waiting for approval.' };
    }
    if (user.account_type === 'coach' && user.coachApproval === 'rejected') {
        return { code: 'coach_rejected', message: 'This coach application was not approved.' };
    }
    return null;
}
