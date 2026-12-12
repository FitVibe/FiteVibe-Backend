import { Schema, Types, model } from 'mongoose';
import { SITE_LANGUAGES, SiteLanguage } from './contactMessageModel';

/**
 * An article for the public website's blog, written by an admin or a coach in the web workspace.
 * training and nutrition match the two tabs of the landing page's blog section.
 * The body is plain text with a small Markdown subset (## headings, lists, **bold**, links), so
 * the website and the app can both render it safely without accepting HTML.
 */
export const ARTICLE_TOPICS = ['training', 'nutrition'] as const;
export type ArticleTopic = (typeof ARTICLE_TOPICS)[number];

export interface ArticleEntity {
    _id?: Types.ObjectId;
    title: string;
    /** The address of its page on the website. Fixed once the article has been published, so links keep working. */
    slug: string;
    excerpt?: string;
    body?: string;
    coverImage?: string;
    /** Worked out from the body when it is saved. */
    readingMinutes: number;
    topic: ArticleTopic;
    language: SiteLanguage;
    isPublished: boolean;
    /** When it was first published; the date the website shows. */
    publishedAt?: Date;
    archivedAt?: Date;
    createdBy?: Types.ObjectId;
    createdAt?: Date;
    updatedAt?: Date;
}

const articleSchema = new Schema<ArticleEntity>(
    {
        title: { type: String, required: true, trim: true },
        slug: { type: String, required: true },
        excerpt: { type: String, required: false },
        body: { type: String, required: false },
        coverImage: { type: String, required: false },
        readingMinutes: { type: Number, required: true, default: 1 },
        topic: { type: String, required: true, enum: ARTICLE_TOPICS },
        language: { type: String, required: true, enum: SITE_LANGUAGES, default: 'en' },
        isPublished: { type: Boolean, required: true, default: false },
        publishedAt: { type: Date, required: false },
        archivedAt: { type: Date, required: false },
        createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: false },
    },
    { timestamps: true },
);

articleSchema.index({ slug: 1 }, { unique: true });
articleSchema.index({ isPublished: 1, archivedAt: 1, topic: 1, publishedAt: -1 });
articleSchema.index({ createdBy: 1, updatedAt: -1 });

const Article = model<ArticleEntity>('Article', articleSchema);

export default Article;
