import React, { useEffect, useRef, useState } from 'react';
import { ALA_CARTE_SERVICES, PRICING_TIERS, REGION_SUPPORT_META } from '../../data/seedState';
import { useJobbees } from '../../context/JobbeesContext';
import { ApiError } from '../../utils/apiClient';
import { formatRegionPrice } from '../../utils/careerEngine';
import { PlanId } from '../../types/jobbees';
import { EditorialDialog } from './EditorialDialog';

interface RazorpayCheckoutResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

async function ensureRazorpayScriptLoaded(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (window.Razorpay) return true;
  return await new Promise<boolean>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]'
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.Razorpay)), { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export function BillingModal({
  open,
  onClose,
  selectedTierId,
  onRequireAuth,
}: {
  open: boolean;
  onClose: () => void;
  selectedTierId: PlanId;
  onRequireAuth?: () => void;
}) {
  const {
    user,
    authenticated,
    region,
    integrationStatus,
    selectPlan,
    initiatePlanPaymentOrder,
    verifyPaymentCheckout,
    setSurface,
    setAtelierTab,
  } = useJobbees();

  const tier = PRICING_TIERS.find((t) => t.id === selectedTierId) || PRICING_TIERS[1];
  const [acknowledgeTerms, setAcknowledgeTerms] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [billingNotice, setBillingNotice] = useState<string | null>(null);
  const idempotencyKeyRef = useRef<string>(crypto.randomUUID());

  useEffect(() => {
    if (open) {
      setBillingError(null);
      setBillingNotice(null);
      setSubmitting(false);
      idempotencyKeyRef.current = crypto.randomUUID();
    }
  }, [open, selectedTierId]);

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setBillingError(null);
    setBillingNotice(null);

    if (!authenticated) {
      onClose();
      onRequireAuth?.();
      return;
    }

    setSubmitting(true);
    try {
      if (tier.baseInr === 0) {
        await selectPlan(tier.id);
        onClose();
        setSurface('atelier');
        setAtelierTab('concierge');
        return;
      }

      const init = await initiatePlanPaymentOrder(tier.id, idempotencyKeyRef.current);
      if (!init.checkout || !init.checkout.keyId || !init.checkout.providerOrderId) {
        setBillingError(
          'Payment order created in pending state, but checkout parameters are incomplete.'
        );
        return;
      }

      const loaded = await ensureRazorpayScriptLoaded();
      if (!loaded || !window.Razorpay) {
        setBillingNotice(
          `Order ${init.order.id} saved (${init.checkout.providerOrderId}), but Razorpay Checkout SDK could not load in this browser context. Complete checkout or check your connection.`
        );
        return;
      }

      const checkout = new window.Razorpay({
        key: init.checkout.keyId,
        amount: init.checkout.amountMinor,
        currency: init.checkout.currency,
        name: 'jobbees',
        description: init.checkout.description || tier.name,
        order_id: init.checkout.providerOrderId,
        prefill: {
          name: user?.fullName,
          email: user?.email,
        },
        handler: async (rzpRes: RazorpayCheckoutResponse) => {
          try {
            await verifyPaymentCheckout({
              orderId: init.order.id,
              razorpayOrderId: rzpRes.razorpay_order_id,
              razorpayPaymentId: rzpRes.razorpay_payment_id,
              razorpaySignature: rzpRes.razorpay_signature,
            });
            onClose();
            setSurface('atelier');
            setAtelierTab('concierge');
          } catch (verErr) {
            setBillingError(
              verErr instanceof ApiError
                ? verErr.message
                : 'Payment confirmation signature check failed.'
            );
          }
        },
        modal: {
          ondismiss: () => {
            setBillingNotice(
              `Checkout dismissed. Order ${init.order.id} remains Pending in Billing History — subscription stays unchanged until verified.`
            );
          },
        },
      });
      checkout.open();
    } catch (err) {
      setBillingError(
        err instanceof ApiError
          ? err.message
          : 'Unable to initiate payment checkout cleanly.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <EditorialDialog
      open={open}
      onClose={onClose}
      title={`${tier.name} — ${formatRegionPrice(tier.baseInr, region)}`}
    >
      <form onSubmit={handleConfirm} style={{ display: 'grid', gap: '1.15rem' }}>
        <p className="body-copy" style={{ color: 'var(--text-on-light-muted)' }}>
          {tier.summary}
        </p>

        <div className="pricing-meta">
          <span>
            <strong>Billing cadence:</strong> {tier.cadence} ({tier.priceRangeLabel})
          </span>
          <span>
            <strong>Human specialist support:</strong>{' '}
            {tier.humanIncluded ? 'Included within published scope' : 'Software-only tier'}
          </span>
          <span>
            <strong>Limits &amp; SLA:</strong> {tier.revisionLimit} · {tier.deliverySla}
          </span>
          <span>
            <strong>Payment gateway:</strong>{' '}
            {integrationStatus?.paymentConfigured
              ? 'Razorpay Orders & HMAC Webhook Verified'
              : 'Razorpay Checkout (requires server merchant credentials)'}
          </span>
        </div>

        {tier.baseInr > 0 && integrationStatus && !integrationStatus.paymentConfigured && (
          <div
            role="status"
            style={{
              padding: '0.85rem 1rem',
              border: '1px solid var(--status-warn)',
              backgroundColor: 'var(--ivory)',
              fontSize: '0.84rem',
              color: 'var(--status-warn)',
            }}
          >
            Server Razorpay merchant keys (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET) are not set.
            Submitting returns a server configuration error (503) rather than simulating payment.
          </div>
        )}

        {billingError && (
          <div
            role="alert"
            style={{
              padding: '0.85rem 1rem',
              border: '1px solid var(--status-err)',
              backgroundColor: 'var(--status-err-bg)',
              color: 'var(--status-err)',
              fontSize: '0.86rem',
            }}
          >
            {billingError}
          </div>
        )}

        {billingNotice && (
          <div
            role="status"
            style={{
              padding: '0.85rem 1rem',
              border: '1px solid var(--bronze-ink)',
              backgroundColor: 'rgba(213, 199, 173, 0.25)',
              fontSize: '0.86rem',
            }}
          >
            {billingNotice}
          </div>
        )}

        <ul className="pricing-list">
          {tier.boundaries.map((b) => (
            <li key={b}>
              <span aria-hidden="true">—</span>
              <span>{b}</span>
            </li>
          ))}
        </ul>

        <label style={{ display: 'flex', gap: '0.65rem', alignItems: 'flex-start', cursor: 'pointer' }}>
          <input
            type="checkbox"
            required
            checked={acknowledgeTerms}
            onChange={(e) => setAcknowledgeTerms(e.target.checked)}
            style={{ marginBlockStart: '0.2rem', accentColor: '#17120F', width: '18px', height: '18px' }}
          />
          <span style={{ fontSize: '0.88rem' }}>
            I have reviewed the published revision limits, delivery timeline, and non-guarantee policy.
          </span>
        </label>

        <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button type="button" className="btn-editorial-outline" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-editorial" disabled={submitting}>
            {submitting
              ? 'Connecting to Gateway…'
              : !authenticated
              ? 'Sign In or Register to Continue'
              : user?.plan === tier.id
              ? 'Active Plan — Open Concierge Tab'
              : tier.baseInr === 0
              ? 'Switch to Free Foundation Dossier'
              : `Initiate ${formatRegionPrice(tier.baseInr, region)} Checkout`}
          </button>
        </div>
      </form>
    </EditorialDialog>
  );
}

export function ConsultationModal({
  open,
  onClose,
  initialServiceId,
  onRequireAuth,
}: {
  open: boolean;
  onClose: () => void;
  initialServiceId?: string;
  onRequireAuth?: () => void;
}) {
  const {
    user,
    authenticated,
    region,
    availableSlots,
    fetchAvailabilitySlots,
    bookConsultation,
    verifyPaymentCheckout,
    setSurface,
    setAtelierTab,
  } = useJobbees();

  const [serviceId, setServiceId] = useState(initialServiceId || ALA_CARTE_SERVICES[0].id);
  const [slotId, setSlotId] = useState('');
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [bookingBusy, setBookingBusy] = useState(false);
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [bookingNotice, setBookingNotice] = useState<string | null>(null);
  const bookingIdemRef = useRef<string>(crypto.randomUUID());

  useEffect(() => {
    if (initialServiceId) setServiceId(initialServiceId);
  }, [initialServiceId]);

  useEffect(() => {
    if (!open || !authenticated) return;
    setBookingError(null);
    setBookingNotice(null);
    bookingIdemRef.current = crypto.randomUUID();
    setLoadingSlots(true);
    void fetchAvailabilitySlots()
      .then((slots) => {
        if (slots.length > 0 && !slots.some((s) => s.id === slotId)) {
          setSlotId(slots[0].id);
        }
      })
      .catch(() => {
        setBookingError('Could not load live specialist availability from server.');
      })
      .finally(() => setLoadingSlots(false));
  }, [open, authenticated, fetchAvailabilitySlots, slotId]);

  const selected =
    ALA_CARTE_SERVICES.find((s) => s.id === serviceId) || ALA_CARTE_SERVICES[0];
  const selectedSlot = availableSlots.find((s) => s.id === slotId);

  const handleBook = async (e: React.FormEvent) => {
    e.preventDefault();
    setBookingError(null);
    setBookingNotice(null);

    if (!authenticated) {
      onClose();
      onRequireAuth?.();
      return;
    }
    if (!slotId) {
      setBookingError('Select an open consultation slot.');
      return;
    }

    setBookingBusy(true);
    try {
      const res = await bookConsultation({
        serviceId: selected.id,
        slotId,
        idempotencyKey: bookingIdemRef.current,
      });

      const checkoutInfo = res.payment?.checkout as
        | {
            keyId?: string;
            providerOrderId?: string;
            amountMinor?: number;
            currency?: string;
            description?: string;
          }
        | undefined;
      const orderInfo = res.payment?.order as { id?: string } | undefined;

      if (res.consultation.status === 'Pending Payment' && checkoutInfo?.providerOrderId && checkoutInfo?.keyId && orderInfo?.id) {
        const loaded = await ensureRazorpayScriptLoaded();
        if (!loaded || !window.Razorpay) {
          setBookingNotice(
            `Slot held (${res.consultation.status}). Complete payment order ${orderInfo.id} once checkout loads.`
          );
          return;
        }

        const rzp = new window.Razorpay({
          key: checkoutInfo.keyId,
          amount: checkoutInfo.amountMinor,
          currency: checkoutInfo.currency,
          name: 'jobbees',
          description: checkoutInfo.description || selected.name,
          order_id: checkoutInfo.providerOrderId,
          prefill: { name: user?.fullName, email: user?.email },
          handler: async (payRes: RazorpayCheckoutResponse) => {
            await verifyPaymentCheckout({
              orderId: orderInfo.id!,
              razorpayOrderId: payRes.razorpay_order_id,
              razorpayPaymentId: payRes.razorpay_payment_id,
              razorpaySignature: payRes.razorpay_signature,
            });
            onClose();
            setSurface('atelier');
            setAtelierTab('concierge');
          },
          modal: {
            ondismiss: () => {
              setBookingNotice(
                `Booking created in "${res.consultation.status}". Complete or cancel payment in Billing & Support.`
              );
            },
          },
        });
        rzp.open();
        return;
      }

      onClose();
      setSurface('atelier');
      setAtelierTab('concierge');
    } catch (err) {
      setBookingError(
        err instanceof ApiError
          ? err.message
          : 'Booking could not be processed on the server.'
      );
      if (authenticated) {
        void fetchAvailabilitySlots();
      }
    } finally {
      setBookingBusy(false);
    }
  };

  return (
    <EditorialDialog
      open={open}
      onClose={onClose}
      title="Schedule Verified Specialist Consultation"
    >
      <form onSubmit={handleBook} style={{ display: 'grid', gap: '1rem' }}>
        <div className="field-group">
          <label htmlFor="consult-service" className="field-label">
            Defined Scope Service (Server-Priced)
          </label>
          <select
            id="consult-service"
            className="field-control"
            value={serviceId}
            onChange={(e) => setServiceId(e.target.value)}
          >
            {ALA_CARTE_SERVICES.map((svc) => (
              <option key={svc.id} value={svc.id}>
                {svc.name} — {formatRegionPrice(svc.priceInr, region)}
              </option>
            ))}
          </select>
        </div>

        <div className="pricing-meta">
          <span>
            <strong>Specialist for Selected Slot:</strong>{' '}
            {selectedSlot ? `${selectedSlot.specialistName} (${selectedSlot.specialistTitle})` : selected.specialist}
          </span>
          <span>
            <strong>Turnaround &amp; Scope:</strong> {selected.turnaround}
          </span>
          <span>{selected.scope}</span>
        </div>

        <div className="field-group">
          <label htmlFor="consult-slot" className="field-label">
            Available Specialist Window ({REGION_SUPPORT_META[region].timezone})
          </label>
          {loadingSlots ? (
            <div style={{ fontSize: '0.86rem', color: 'var(--text-on-light-muted)' }}>
              Checking live slot availability on server…
            </div>
          ) : availableSlots.length === 0 ? (
            <div style={{ fontSize: '0.86rem', color: 'var(--status-warn)' }}>
              No open slots available right now. Check back after a specialist opens new hours.
            </div>
          ) : (
            <select
              id="consult-slot"
              className="field-control"
              value={slotId}
              onChange={(e) => setSlotId(e.target.value)}
            >
              {availableSlots.map((slot) => (
                <option key={slot.id} value={slot.id}>
                  {slot.slotLabel} — {slot.specialistName}
                </option>
              ))}
            </select>
          )}
        </div>

        {bookingError && (
          <div
            role="alert"
            style={{
              padding: '0.8rem 0.95rem',
              border: '1px solid var(--status-err)',
              backgroundColor: 'var(--status-err-bg)',
              color: 'var(--status-err)',
              fontSize: '0.85rem',
            }}
          >
            {bookingError}
          </div>
        )}

        {bookingNotice && (
          <div
            role="status"
            style={{
              padding: '0.8rem 0.95rem',
              border: '1px solid var(--bronze-ink)',
              backgroundColor: 'rgba(213, 199, 173, 0.25)',
              fontSize: '0.85rem',
            }}
          >
            {bookingNotice}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
          <button type="button" className="btn-editorial-outline" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn-editorial"
            disabled={bookingBusy || (authenticated && availableSlots.length === 0)}
          >
            {bookingBusy
              ? 'Reserving Slot…'
              : !authenticated
              ? 'Sign In to Book Slot'
              : `Reserve Slot (${formatRegionPrice(selected.priceInr, region)})`}
          </button>
        </div>
      </form>
    </EditorialDialog>
  );
}
