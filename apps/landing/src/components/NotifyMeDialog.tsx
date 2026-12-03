import React, { useState } from 'react';
import { z } from 'zod';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
  Button,
  ErrorDetailsAlert,
} from '@abrainoconscious/ui/landing-dialog';
import { Bell, CheckCircle2 } from 'lucide-react';
import { getLandingSupabase } from '../lib/supabase';

const NotifySchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.'),
  phone: z
    .string()
    .trim()
    .refine((val) => !val || val.replace(/\D/g, '').length >= 8, 'Enter a valid phone number or leave blank.')
    .optional()
    .default(''),
});

export interface NotifyMeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  program: { id: string; title: string; slug: string } | null;
}

export const NotifyMeDialog: React.FC<NotifyMeDialogProps> = ({ open, onOpenChange, program }) => {
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) {
      setDone(false);
      setError(null);
    }
    onOpenChange(nextOpen);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!program) return;
    setError(null);

    const parsed = NotifySchema.safeParse({ email, phone });
    if (!parsed.success) {
      setError({ message: parsed.error.issues[0]?.message || 'Please check your input.' });
      return;
    }

    setSubmitting(true);
    try {
      const cleanPhone = parsed.data.phone ? parsed.data.phone.trim() : undefined;
      const client = await getLandingSupabase();
      const { error: rpcErr } = await client.rpc('register_payment_interest', {
        p_program_id: program.id,
        p_email: parsed.data.email.toLowerCase(),
        ...(cleanPhone ? { p_phone: cleanPhone } : {}),
      });

      if (rpcErr) {
        setError(rpcErr);
        setSubmitting(false);
        return;
      }

      setDone(true);
      setSubmitting(false);
    } catch (err) {
      setError(err);
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent size="md">
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-amber-500" />
              <span>Notify Me When Enrolment Opens</span>
            </DialogTitle>
            <DialogDescription>
              Online payments are currently opening soon. Leave your email for{' '}
              <strong className="text-white">{program?.title || 'this program'}</strong> and we will notify you first.
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-4">
            {error ? <ErrorDetailsAlert error={error} onDismiss={() => setError(null)} /> : null}

            {done ? (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-5 text-center space-y-2">
                <CheckCircle2 className="h-8 w-8 text-emerald-400 mx-auto" />
                <p className="font-serif text-base font-bold text-white">You are on the notification list</p>
                <p className="text-xs text-[#8D9FA4]">
                  We recorded <strong className="text-white">{email}</strong> for <strong className="text-white">{program?.title}</strong>.
                </p>
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <label htmlFor="notify-email" className="block text-xs font-semibold text-white">
                    Email Address <span className="text-amber-400">*</span>
                  </label>
                  <input
                    id="notify-email"
                    type="email"
                    required
                    placeholder="you@domain.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#556B71] focus:border-amber-500 focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="notify-phone" className="block text-xs font-semibold text-white">
                    WhatsApp / Phone <span className="text-[#8D9FA4] font-normal">(optional)</span>
                  </label>
                  <input
                    id="notify-phone"
                    type="tel"
                    placeholder="+91 9876543210"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#556B71] focus:border-amber-500 focus:outline-none"
                  />
                </div>
              </>
            )}
          </DialogBody>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => handleClose(false)}>
              {done ? 'Close' : 'Cancel'}
            </Button>
            {!done && (
              <Button type="submit" variant="primary" disabled={submitting}>
                {submitting ? 'Saving...' : 'Notify Me'}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
