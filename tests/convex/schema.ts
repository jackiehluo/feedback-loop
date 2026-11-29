import { defineSchema, defineTable } from 'convex/server';
import { feedbackTable } from '../../src/convex';
export default defineSchema({ users: defineTable({}), changeRequests: feedbackTable() });
