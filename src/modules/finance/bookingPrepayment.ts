import { CustomerModel } from '../customers/customers.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { InvoiceModel } from './invoices.model';
import { recordVerifiedGatewayPayment } from './payments.service';

/**
 * A booking paid online with Razorpay carries its payment on the job. When
 * the job's invoice is issued, that money becomes a verified receipt on it,
 * so the customer is never asked to pay twice. Safe to run more than once.
 */
export async function applyBookingPrepayment(invoice: { _id: { toString(): string }; serviceRequestId?: { toString(): string } | null; customerId: { toString(): string }; total: number; amountPaid: number }): Promise<boolean> {
  if (!invoice.serviceRequestId) return false;
  try {
    const job = await ServiceRequestModel.findById(invoice.serviceRequestId).select('prepayment');
    const prepayment = job?.prepayment;
    if (!job || !prepayment?.paymentId) return false;
    if (prepayment.appliedAt && prepayment.invoiceId) {
      const earlier = await InvoiceModel.findById(prepayment.invoiceId).select('status');
      if (earlier && earlier.status !== 'CANCELLED') return false;
    }
    const outstanding = Math.round((invoice.total - invoice.amountPaid) * 100) / 100;
    const amount = Math.min(prepayment.amount, outstanding);
    if (amount > 0) {
      const customer = await CustomerModel.findById(invoice.customerId).select('userId');
      await recordVerifiedGatewayPayment(invoice._id.toString(), { idempotencyKey: `razorpay:${prepayment.paymentId}`, amount, method: 'GATEWAY', reference: prepayment.paymentId }, { sub: customer?.userId?.toString() ?? '', role: 'CUSTOMER' });
    }
    if (prepayment.amount > amount) console.warn('[prepayment] Paid more than the invoice; refund the difference', invoice._id.toString(), prepayment.amount - amount);
    await ServiceRequestModel.updateOne({ _id: job._id }, { $set: { 'prepayment.invoiceId': invoice._id, 'prepayment.appliedAt': new Date() } });
    return amount > 0;
  } catch (error) {
    // The invoice stays issued; finance sees the unpaid balance and the job's prepayment.
    console.error('[prepayment] Could not apply booking payment to invoice', invoice._id.toString(), error);
    return false;
  }
}
