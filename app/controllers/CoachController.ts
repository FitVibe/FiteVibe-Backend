import CoachMembersService, { MEMBER_SORTS } from '../services/CoachMembersService';
import CoachProfileService from '../services/CoachProfileService';
import { parseListQuery } from '../utils/listQuery';
import { idParam } from '../utils/validate';
import { routeFor } from './route';

const route = routeFor('CoachController');
const NO_MEMBER = "This member doesn't exist, or isn't assigned to you.";

/** The coach's own workspace under /api/coach: their website profile and their members. Coaches only. */
export default class CoachController {
    constructor(
        private readonly profiles: CoachProfileService,
        private readonly members: CoachMembersService,
    ) {}

    /** GET /api/coach/summary: members and profile status for the overview. */
    summary = route('summary', async (req) => {
        const [members, profile] = await Promise.all([this.members.summary(req.user as any), this.profiles.summary(req.user as any)]);
        return { members, profile };
    });

    profile = route('profile', (req) => this.profiles.mine(req.user as any));
    saveProfile = route('saveProfile', (req) => this.profiles.save(req.user as any, req.body));
    setProfileStatus = route('setProfileStatus', (req) => this.profiles.setPublished(req.user as any, req.body?.published));

    /** GET /api/coach/members?search=&activity=all|active|quiet&sort=name|recent|joined&skip=&limit= */
    memberList = route('memberList', (req) =>
        this.members.list(req.user as any, parseListQuery(req.query, { sorts: MEMBER_SORTS, defaultSort: 'recent' }), {
            activity: typeof req.query.activity === 'string' ? req.query.activity : undefined,
        }),
    );

    member = route('member', (req) => this.members.get(req.user as any, idParam(req, NO_MEMBER)));
}
