import { sampleOnlineReview } from "./review-sample.js";

const rate = Number(process.env.REVIEW_SAMPLE_RATE ?? 0.2);
const limit = Number(process.env.REVIEW_SAMPLE_LIMIT ?? 5);
const result = await sampleOnlineReview({ rate, limit });
console.log(JSON.stringify({ ...result, rate, limit }, null, 2));
