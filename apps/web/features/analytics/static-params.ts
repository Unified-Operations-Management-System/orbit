// IDs for generateStaticParams. With Cache Components, dynamic routes need at least one
// sample param so the build can prerender and validate them; any other id renders on request.
// These are the dev seed's records (services/api/internal/cost/seed/dev).
export const purchaseOrderIds = () => ["po-1042", "po-1045", "po-1046", "po-1047"].map((poId) => ({ poId }));
export const shipmentIds = () => ["shp-0007", "shp-0009", "shp-0010"].map((shipmentId) => ({ shipmentId }));
