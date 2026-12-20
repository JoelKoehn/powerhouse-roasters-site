const { getStore, connectLambda } = require("@netlify/blobs");
const { isAuthorized, unauthorizedResponse } = require("./helpers/auth");

// Reviews waiting for approval, for the dashboard.
exports.handler = async (event) => {
  if (!(await isAuthorized(event))) return unauthorizedResponse();

  try {
    connectLambda(event);
    const store = getStore("reviews");
    const { blobs } = await store.list();
    const reviews = [];
    for (const blob of blobs) {
      try {
        const review = JSON.parse(await store.get(blob.key));
        if (!review.approved) reviews.push(review);
      } catch (_) {}
    }
    reviews.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reviews })
    };
  } catch (error) {
    console.error("list-reviews error:", error);
    return { statusCode: 500, body: JSON.stringify({ error: error.message }) };
  }
};
