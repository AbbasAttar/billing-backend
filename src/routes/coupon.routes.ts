import { Router } from 'express';
import { check, forCustomer, issue, markSent, offer, report } from '../controllers/coupon.controller';

const router = Router();

router.get('/', report); // admin only (see accessPolicy)
router.post('/issue', issue);
router.post('/offer', offer); // admin only
router.post('/check', check);
router.get('/customer/:id', forCustomer);
router.post('/:code/sent', markSent);

export default router;
