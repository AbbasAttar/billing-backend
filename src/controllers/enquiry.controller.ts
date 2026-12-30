import { Request, Response, NextFunction } from 'express';
import { Enquiry } from '../models/Enquiry.model';
import { readEnquiry } from '../services/enquiry';
import { sendEnquiryAlert } from '../services/fcm';

const KEEP = 500;

// ── POST /api/public/enquiry { name, phone, about, message?, photoUrl?, page? } ──
export const placeEnquiry = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // A box people cannot see; only robots fill it.
    if (req.body?.website) { res.status(201).json({ success: true }); return; }
    const read = readEnquiry(req.body);
    if ('problem' in read) { res.status(400).json({ message: read.problem, field: read.field }); return; }
    await Enquiry.create({ ...read.enquiry, status: 'new' } as any);
    await sendEnquiryAlert(read.enquiry);
    res.status(201).json({ success: true });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/enquiries ───────────────────────────────────────────────────────
export const listEnquiries = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await Enquiry.find().sort({ createdAt: -1 }).limit(KEEP).lean());
  } catch (err) {
    next(err);
  }
};

// ── PATCH /api/enquiries/:id { done, note? } ─────────────────────────────────
export const answerEnquiry = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const done = req.body?.done === true;
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : undefined;
    const saved = await Enquiry.findByIdAndUpdate(
      String(req.params.id),
      { $set: { status: done ? 'done' : 'new', doneAt: done ? new Date() : null, ...(note !== undefined ? { note: note || null } : {}) } },
      { new: true },
    );
    if (!saved) { res.status(404).json({ message: 'This enquiry is not there any more.' }); return; }
    res.json(saved);
  } catch (err) {
    next(err);
  }
};

// ── DELETE /api/enquiries/:id (admin only) ───────────────────────────────────
export const deleteEnquiry = async (req: Request, res: Response, next: NextFunction) => {
  try {
    await Enquiry.deleteOne({ _id: String(req.params.id) });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
};
