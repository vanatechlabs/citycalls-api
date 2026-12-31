import { Request, Response, NextFunction } from 'express';
import * as notificationsService from './notifications.service';
import * as pushCampaigns from './pushCampaigns.service';
import * as firebaseKey from './firebaseKey.service';
import * as autopilot from './festivalAutopilot';
import * as partnerMessages from '../partner-notifications/partnerNotifications';
import { recordDeliveryReport } from '../partner-notifications/deliveryReports';
import { sendSuccess, paramAsString } from '../../lib/apiResponse';
import { ScopedRequest } from '../../middleware/permission.middleware';
import { UnauthorizedError } from '../../lib/errors';

export async function listMyNotificationsHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const { items, meta } = await notificationsService.listMyNotifications(req.user.sub, req.query as never);
    sendSuccess(res, items, 'Notifications fetched successfully', meta);
  } catch (err) {
    next(err);
  }
}

export async function markReadHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const notification = await notificationsService.markRead(paramAsString(req.params.id), req.user.sub);
    sendSuccess(res, notification, 'Notification marked as read');
  } catch (err) {
    next(err);
  }
}

export async function unreadCountHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const { channel, audience } = req.query as { channel?: string; audience?: 'CUSTOMER' | 'STAFF' | 'VENDOR' };
    const count = await notificationsService.getUnreadCount(req.user.sub, channel, audience);
    sendSuccess(res, { count }, 'Unread count fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function listTemplatesHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const templates = await notificationsService.listTemplates(req.query.triggerKey as string | undefined);
    sendSuccess(res, templates, 'Notification templates fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function updateTemplateHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const template = await notificationsService.updateTemplate(paramAsString(req.params.id), req.body, req.user);
    sendSuccess(res, template, 'Notification template updated successfully');
  } catch (err) {
    next(err);
  }
}

export async function partnerMessagesHandler(_req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await partnerMessages.partnerMessageOverview(), 'Partner messages fetched');
  } catch (err) {
    next(err);
  }
}

export async function partnerMessageLogHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const { items, meta } = await partnerMessages.partnerMessageLog(req.query as unknown as partnerMessages.MessageLogFilters);
    sendSuccess(res, items, 'Message log fetched', meta);
  } catch (err) {
    next(err);
  }
}

export async function sendPartnerMessageAgainHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    sendSuccess(res, await partnerMessages.sendPartnerMessageAgain(paramAsString(req.params.id), req.user), 'It will be sent in a few seconds');
  } catch (err) {
    next(err);
  }
}

/** Called by AiSensy, not by a person: the signature is the login. */
export async function aisensyWebhookHandler(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await recordDeliveryReport(req.body, req.get('x-aisensy-signature')), 'ok');
  } catch (err) {
    next(err);
  }
}

export async function pushStatusHandler(_req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await pushCampaigns.getPushStatus(), 'Push status fetched');
  } catch (err) {
    next(err);
  }
}

export async function listPushCampaignsHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const { items, meta } = await pushCampaigns.listPushCampaigns(req.query as never);
    sendSuccess(res, items, 'Push messages fetched', meta);
  } catch (err) {
    next(err);
  }
}

export async function createPushCampaignHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const campaign = await pushCampaigns.createPushCampaign(req.body, req.user);
    sendSuccess(res, campaign, campaign.scheduledAt.getTime() > Date.now() ? 'Message scheduled' : 'Message is being sent', undefined, 201);
  } catch (err) {
    next(err);
  }
}

export async function cancelPushCampaignHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    sendSuccess(res, await pushCampaigns.cancelPushCampaign(paramAsString(req.params.id), req.user), 'Message cancelled');
  } catch (err) {
    next(err);
  }
}

export async function firebaseKeyStatusHandler(_req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await firebaseKey.getFirebaseKeyStatus(), 'Firebase key status fetched');
  } catch (err) {
    next(err);
  }
}

export async function saveFirebaseKeyHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    sendSuccess(res, await firebaseKey.saveFirebaseKey(req.body.serviceAccount, req.user), 'Firebase key saved. Phone pop-ups are on.');
  } catch (err) {
    next(err);
  }
}

export async function removeFirebaseKeyHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    sendSuccess(res, await firebaseKey.removeFirebaseKey(req.user), 'Firebase key removed');
  } catch (err) {
    next(err);
  }
}

export async function festivalAutopilotHandler(_req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await autopilot.getFestivalAutopilot(), 'Festival autopilot fetched');
  } catch (err) {
    next(err);
  }
}

export async function updateFestivalAutopilotHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    sendSuccess(res, await autopilot.updateFestivalAutopilot(req.body, req.user), 'Festival autopilot saved');
  } catch (err) {
    next(err);
  }
}
