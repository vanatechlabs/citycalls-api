import { Response, NextFunction } from 'express';
import * as customerService from './customers.service';
import { sendSuccess, paramAsString } from '../../lib/apiResponse';
import { ScopedRequest } from '../../middleware/permission.middleware';
import { UnauthorizedError, NotFoundError } from '../../lib/errors';
import { isCustomerRole } from '../../lib/ownCustomerScope';
function assertOwnCustomer(
  customer: { userId?: { toString(): string } | string },
  req: ScopedRequest
): void {
  if (req.scope !== 'OWN') return;
  const ownerId = customer.userId?.toString();
  if (!req.user || ownerId !== req.user.sub) {
    throw new NotFoundError('Customer not found');
  }
}

export async function listCustomersHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    // An app customer holds customers.view for their own record only.
    const ownerUserId = req.user && isCustomerRole(req.user.role) ? req.user.sub : undefined;
    const { items, meta } = await customerService.listCustomers(req.query as never, ownerUserId);
    sendSuccess(res, items, 'Customers fetched successfully', meta);
  } catch (err) {
    next(err);
  }
}

export async function getCustomerHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const customer = await customerService.getCustomer(paramAsString(req.params.id));
    assertOwnCustomer(customer, req);
    sendSuccess(res, customer, 'Customer fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function getOwnCustomerHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const customer = await customerService.findOrCreateOwnCustomer(req.user.sub);
    sendSuccess(res, customer, 'Customer profile fetched successfully');
  } catch (err) {
    next(err);
  }
}

// "me"-scoped, not :id + ownership-check — resolving the caller's own
// Customer record via findOrCreateOwnCustomer already guarantees the token
// can only ever affect the caller's own document, so there's no separate
// scope check needed here (unlike every :id-taking handler above).
export async function updateOwnCustomerHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const ownCustomer = await customerService.findOrCreateOwnCustomer(req.user.sub);
    const customer = await customerService.updateCustomer(ownCustomer.id, req.body);
    sendSuccess(res, customer, 'Customer profile updated successfully');
  } catch (err) {
    next(err);
  }
}

export async function addOwnAddressHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const ownCustomer = await customerService.findOrCreateOwnCustomer(req.user.sub);
    const customer = await customerService.addAddress(ownCustomer.id, req.body);
    sendSuccess(res, customer, 'Address added successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function updateOwnAddressHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const ownCustomer = await customerService.findOrCreateOwnCustomer(req.user.sub);
    const customer = await customerService.updateAddress(ownCustomer.id, paramAsString(req.params.addressId), req.body);
    sendSuccess(res, customer, 'Address updated successfully');
  } catch (err) {
    next(err);
  }
}

export async function deleteOwnAddressHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const ownCustomer = await customerService.findOrCreateOwnCustomer(req.user.sub);
    const customer = await customerService.deleteAddress(ownCustomer.id, paramAsString(req.params.addressId));
    sendSuccess(res, customer, 'Address deleted successfully');
  } catch (err) {
    next(err);
  }
}

export async function listOwnProductsHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const ownCustomer = await customerService.findOrCreateOwnCustomer(req.user.sub);
    const products = await customerService.listProducts(ownCustomer.id);
    sendSuccess(res, products, 'Products fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function addOwnProductHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const ownCustomer = await customerService.findOrCreateOwnCustomer(req.user.sub);
    const product = await customerService.addProduct(ownCustomer.id, req.body);
    sendSuccess(res, product, 'Product added successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function updateOwnConsentHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const ownCustomer = await customerService.findOrCreateOwnCustomer(req.user.sub);
    const { channel, state, reason } = req.body as { channel: 'whatsapp' | 'email' | 'sms'; state: 'GRANTED' | 'REVOKED' | 'NOT_ASKED'; reason?: string };
    const customer = await customerService.updateConsent(ownCustomer.id, channel, state, reason, req.user);
    sendSuccess(res, customer, 'Consent updated successfully');
  } catch (err) {
    next(err);
  }
}

export async function registerFcmTokenHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const { token } = req.body as { token: string };
    const customer = await customerService.findOrCreateOwnCustomer(req.user.sub);
    await customerService.registerFcmToken(customer.id, token);
    sendSuccess(res, null, 'Push token registered successfully');
  } catch (err) {
    next(err);
  }
}

export async function unregisterFcmTokenHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const { token } = req.body as { token: string };
    const customer = await customerService.findOrCreateOwnCustomer(req.user.sub);
    await customerService.unregisterFcmToken(customer.id, token);
    sendSuccess(res, null, 'Push token unregistered successfully');
  } catch (err) {
    next(err);
  }
}

export async function findDuplicatesHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const { mobile, gstin, businessName, name } = req.query as Record<string, string | undefined>;
    // ?for=CC-000123 (or a mobile): who else might be this customer.
    if (typeof req.query.for === 'string' && req.query.for.trim()) {
      sendSuccess(res, await customerService.findPossibleDuplicatesOf(req.query.for), 'Possible duplicates fetched successfully');
      return;
    }
    const duplicates = await customerService.findDuplicates({ mobile, gstin, businessName, name });
    sendSuccess(res, duplicates, 'Potential duplicates fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function createCustomerHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const result = await customerService.createCustomer(req.body);
    const message =
      result.potentialDuplicates.length > 0
        ? 'Customer created successfully — review potential duplicates'
        : 'Customer created successfully';
    sendSuccess(res, result, message, null, 201);
  } catch (err) {
    next(err);
  }
}

export async function updateCustomerHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const id = paramAsString(req.params.id);
    assertOwnCustomer(await customerService.getCustomer(id), req);
    const customer = await customerService.updateCustomer(id, req.body);
    sendSuccess(res, customer, 'Customer updated successfully');
  } catch (err) {
    next(err);
  }
}

export async function deleteCustomerHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const id = paramAsString(req.params.id);
    assertOwnCustomer(await customerService.getCustomer(id), req);
    await customerService.deleteCustomer(id);
    sendSuccess(res, null, 'Customer deleted successfully');
  } catch (err) {
    next(err);
  }
}

export async function addAddressHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const id = paramAsString(req.params.id);
    assertOwnCustomer(await customerService.getCustomer(id), req);
    const customer = await customerService.addAddress(id, req.body);
    sendSuccess(res, customer, 'Address added successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function updateAddressHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const id = paramAsString(req.params.id);
    assertOwnCustomer(await customerService.getCustomer(id), req);
    const customer = await customerService.updateAddress(id, paramAsString(req.params.addressId), req.body);
    sendSuccess(res, customer, 'Address updated successfully');
  } catch (err) {
    next(err);
  }
}

export async function deleteAddressHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const id = paramAsString(req.params.id);
    assertOwnCustomer(await customerService.getCustomer(id), req);
    const customer = await customerService.deleteAddress(id, paramAsString(req.params.addressId));
    sendSuccess(res, customer, 'Address deleted successfully');
  } catch (err) {
    next(err);
  }
}

export async function getCustomerHistoryHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const id = paramAsString(req.params.id);
    assertOwnCustomer(await customerService.getCustomer(id), req);
    const history = await customerService.getCustomerHistory(id);
    sendSuccess(res, history, 'Customer history fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function addProductHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const id = paramAsString(req.params.id);
    assertOwnCustomer(await customerService.getCustomer(id), req);
    const product = await customerService.addProduct(id, req.body);
    sendSuccess(res, product, 'Product added successfully', null, 201);
  } catch (err) {
    next(err);
  }
}

export async function listProductsHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    const id = paramAsString(req.params.id);
    assertOwnCustomer(await customerService.getCustomer(id), req);
    const products = await customerService.listProducts(id);
    sendSuccess(res, products, 'Products fetched successfully');
  } catch (err) {
    next(err);
  }
}

export async function updateConsentHandler(req: ScopedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new UnauthorizedError();
    const id = paramAsString(req.params.id);
    assertOwnCustomer(await customerService.getCustomer(id), req);
    const { channel, state, reason } = req.body as { channel: 'whatsapp' | 'email' | 'sms'; state: 'GRANTED' | 'REVOKED' | 'NOT_ASKED'; reason?: string };
    const customer = await customerService.updateConsent(id, channel, state, reason, req.user);
    sendSuccess(res, customer, 'Consent updated successfully');
  } catch (err) {
    next(err);
  }
}
