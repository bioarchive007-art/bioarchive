export const runtime = 'edge';

import { NextRequest, NextResponse } from 'next/server';
import { authorizeAdminRequest } from '@/lib/auth';
import { parseEmailRecipients, sendUserNotificationBatch } from '@/lib/notify';
import { getRecordedUserEmails } from '@/lib/sheets';
import { serverError } from '@/lib/errors';

/**
 * POST /api/admin/notify-users
 *
 * Admin-only endpoint to either load recorded user emails from Google Sheets
 * or send a privacy-preserving BCC notification email batch via Brevo/Resend.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      adminToken,
      action = 'send',
      recipients,
      subject,
      heading,
      message,
      ctaLabel,
      ctaUrl,
    } = body;

    const auth = await authorizeAdminRequest(request, adminToken);
    if (!auth.authorized) {
      return NextResponse.json(
        { error: auth.error || 'Forbidden' },
        { status: auth.status || 403 }
      );
    }

    if (action === 'load_sheet_emails') {
      const emails = await getRecordedUserEmails();
      return NextResponse.json({ success: true, emails });
    }

    const parsed = parseEmailRecipients(recipients || '');
    if (parsed.valid.length === 0) {
      return NextResponse.json(
        { error: 'Please provide at least one valid recipient email address.' },
        { status: 400 }
      );
    }

    const cleanSubject = String(subject || '').trim();
    const cleanMessage = String(message || '').trim();
    if (!cleanSubject || !cleanMessage) {
      return NextResponse.json(
        { error: 'Email subject and message body are required.' },
        { status: 400 }
      );
    }

    const result = await sendUserNotificationBatch({
      recipients: parsed.valid,
      subject: cleanSubject,
      heading: String(heading || 'Semester Contribution Reminder').trim(),
      message: cleanMessage,
      ctaLabel: ctaLabel ? String(ctaLabel).trim() : undefined,
      ctaUrl: ctaUrl ? String(ctaUrl).trim() : undefined,
    });

    if (result.sentCount === 0 && result.errors.length > 0) {
      return NextResponse.json(
        {
          error: result.errors.join(' | '),
          ...result,
          invalidCount: parsed.invalid.length,
        },
        { status: 502 }
      );
    }

    return NextResponse.json({
      success: result.failedCount === 0,
      ...result,
      invalidCount: parsed.invalid.length,
    });
  } catch (err: any) {
    console.error('[api/admin/notify-users] Error:', err);
    return NextResponse.json(
      { error: serverError(err, 'Failed to send user notifications. Please try again.') },
      { status: 500 }
    );
  }
}
