import { Router } from 'express';
import {
  getProducts,
  getProductBySlug,
  getCategories,
  searchPublic,
  getHomepage,
  getBlogList,
  getBlogBySlug,
  postBlogEvent,
  getStore,
  getGoogleRating,
  getInstagramPosts,
  getRecentSalesList,
  getTopAttarsList,
  getLensCatalog,
  getLensPricingLookup,
  getPublicCoatings,
  getPublicColors,
  getMyOrders,
  getOrderById,
  getMyInvoices,
  getInvoiceById,
  getInvoicePayInfo,
} from '../controllers/public.controller';
import { createReviewDraft, getPublicBill, recordBillEvent, submitBillFeedback } from '../controllers/billFeedback.controller';

import { uploadPrescription } from '../controllers/upload.controller';
import { publicCache, publicRateLimit } from '../middleware/publicCache';
import { orderRateLimit, ratingRateLimit, readerRateLimit, uploadRateLimit } from '../middleware/rateLimits';
import { getCheckoutOptions, placeWebOrder } from '../controllers/webOrder.controller';
import { placeEnquiry } from '../controllers/enquiry.controller';
import { attachCustomer } from '../middleware/auth';

const router = Router();

router.use(publicRateLimit);

// Catalog endpoints are identical for every visitor, so the CDN may cache them.
router.get('/products', publicCache(300, 600), getProducts);
router.get('/products/:category/:slug', publicCache(300, 600), getProductBySlug);
router.get('/categories', publicCache(3600, 7200), getCategories);
router.get('/search', publicCache(60, 300), searchPublic);
router.get('/homepage', publicCache(300, 600), getHomepage);
router.get('/blog', publicCache(300, 600), getBlogList);
router.get('/blog/:slug', publicCache(300, 600), getBlogBySlug);
router.post('/blog/:slug/event', readerRateLimit, postBlogEvent);
router.get('/store', publicCache(3600, 7200), getStore);
// Asked live from Google each time; each call counts against the key's monthly quota.
router.get('/google-rating', ratingRateLimit, getGoogleRating);
router.get('/checkout', getCheckoutOptions);
router.post('/order', orderRateLimit, attachCustomer, placeWebOrder);
router.post('/enquiry', orderRateLimit, placeEnquiry);
router.get('/recent-sales', publicCache(1800, 3600), getRecentSalesList);
router.get('/top-attars', publicCache(3600, 7200), getTopAttarsList);
router.get('/instagram-posts', publicCache(300, 600), getInstagramPosts);
router.get('/lens-catalog', publicCache(300, 600), getLensCatalog);
router.get('/lens-pricing-lookup', publicCache(300, 600), getLensPricingLookup);
router.get('/coatings', publicCache(3600, 7200), getPublicCoatings);
router.get('/colors', publicCache(3600, 7200), getPublicColors);

// Pay-online link from the WhatsApp invoice / reminder: invoice number and balance only.
router.get('/pay/:id', getInvoicePayInfo);

// Online bill from the WhatsApp invoice, with its rating prompt and review-funnel beacons.
router.get('/bill/:id', getPublicBill);
router.post('/bill/:id/event', recordBillEvent);
router.post('/bill/:id/feedback', submitBillFeedback);
router.post('/bill/:id/review-draft', createReviewDraft);

// Per-user data: never cached. Identity comes from the customer session token.
router.use(['/my-orders', '/my-invoices', '/orders', '/invoices'], attachCustomer);
router.get('/my-orders', getMyOrders);
router.get('/my-invoices', getMyInvoices);
router.get('/orders/:id', getOrderById);
router.get('/invoices/:id', getInvoiceById);

// Checkout prescription photo/PDF (JSON data URL; app.ts gives this path a larger body limit).
router.post('/upload', uploadRateLimit, uploadPrescription);

export default router;
