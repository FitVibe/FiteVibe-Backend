import { Request, Response, NextFunction } from 'express';

export const isAuthenticated = (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user || (req.isAuthenticated && !req.isAuthenticated())) {
        res.status(401).json({ status: "error", message: "Not authenticated" });
        return;
    }
    next();
};

/**
 * Allows only the listed account types. Use after isAuthenticated.
 * 401 when signed out, 403 when signed in with another account type.
 */
export const requireRole = (...roles: Array<'client' | 'coach' | 'admin'>) =>
    (req: Request, res: Response, next: NextFunction): void => {
        const user = req.user as { account_type?: string } | undefined;
        if (!user) {
            res.status(401).json({ status: "error", message: "Not authenticated", code: "not_authenticated" });
            return;
        }
        if (!user.account_type || !roles.includes(user.account_type as any)) {
            res.status(403).json({ status: "error", message: "You do not have access to this resource", code: "forbidden" });
            return;
        }
        next();
    };
