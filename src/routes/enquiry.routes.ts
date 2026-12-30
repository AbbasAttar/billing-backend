import { Router } from 'express';
import { answerEnquiry, deleteEnquiry, listEnquiries } from '../controllers/enquiry.controller';

const router = Router();
router.get('/', listEnquiries);
router.patch('/:id', answerEnquiry);
router.delete('/:id', deleteEnquiry);

export default router;
