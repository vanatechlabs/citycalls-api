import { Response, NextFunction } from 'express';
import * as notificationsService from './notifications.service';
import * as pushCampaigns from './pushCampaigns.service';
import * as firebaseKey from './firebaseKey.service';
import * as autopilot from './festivalAutopilot';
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
    const template = await notificationsService.updateTemplate(paramAsString(req.params.id), req.body);
    sendSuccess(res, template, 'Notification template updated successfully');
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
