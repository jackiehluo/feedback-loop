import { defineSchema } from 'convex/server';
import { feedbackTable } from '../../src/convex';

// The feedback hub: change requests from apps without a backend of their own, each kept under the app it came from.
export default defineSchema({ changeRequests: feedbackTable(null) });
