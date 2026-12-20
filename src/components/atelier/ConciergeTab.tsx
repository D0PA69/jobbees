import React, { useState } from 'react';
import { PRICING_TIERS, REGION_SUPPORT_META } from '../../data/seedState';
import { useJobbees } from '../../context/JobbeesContext';
import {
  MarketRegion,
  PlanId,
  SupportTicketCategory,
  SupportTicketPriority,
} from '../../types/jobbees';
import { ApiError } from '../../utils/apiClient';
import { formatRegionPrice } from '../../utils/careerEngine';

export function ConciergeTab({
  onOpenBilling,
  onOpenConsultation,
}: {
  onOpenBilling: (planId: PlanId) => void;
  onOpenConsultation: () => void;
}) {
  const {
    user,
    consultations,
    availableSlots,
    paymentOrders,
    supportTickets,
    notifications,
    integrationStatus,
    region,
    setRegion,
    cancelPaymentOrder,
    cancelConsultationBooking,
    rescheduleConsultationBooking,
    submitSupportTicket,
    replySupportTicket,
    exportAccountJson,
  } = useJobbees();

  const currentPlan = user?.plan ?? 'free';
  const activeTier =
    PRICING_TIERS.find((t) => t.id === currentPlan) || PRICING_TIERS[0];

  const [topic, setTopic] = useState('Delegated application clarification');
  const [category, setCategory] = useState<SupportTicketCategory>('general');
  const [priority, setPriority] = useState<SupportTicketPriority>('normal');
  const [message, setMessage] = useState('');
  const [supportRegion, setSupportRegion] = useState<MarketRegion>(region);
  const [ticketSubmitting, setTicketSubmitting] = useState(false);
  const [ticketError, setTicketError] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [consultError, setConsultError] = useState<string | null>(null);
  const [rescheduleTarget, setRescheduleTarget] = useState<Record<string, string>>({});
  const [payError, setPayError] = useState<string | null>(null);

  const handleSupportSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTicketError(null);
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.querySelector<HTMLElement>(':invalid')?.focus();
      return;
    }
    setTicketSubmitting(true);
    try {
      await submitSupportTicket(topic, message, supportRegion, category, priority);
      setMessage('');
    } catch (err) {
      setTicketError(err instanceof ApiError ? err.message : 'Unable to submit support ticket.');
    } finally {
      setTicketSubmitting(false);
    }
  };

  const handleReplySubmit = async (ticketId: string) => {
    const body = (replyDrafts[ticketId] || '').trim();
    if (body.length < 2) return;
    setTicketError(null);
    try {
      await replySupportTicket(ticketId, body);
      setReplyDrafts((prev) => ({ ...prev, [ticketId]: '' }));
    } catch (err) {
      setTicketError(err instanceof ApiError ? err.message : 'Unable to post ticket reply.');
    }
  };

  return (
    <div style={{ display: 'grid', gap: '2.5rem' }}>
      <div className="studio-split">
        {/* 16 · Subscription Billing & Payment History */}
        <section className="folio-panel" aria-labelledby="billing-panel-heading">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.5rem',
              marginBlockEnd: '0.75rem',
            }}
          >
            <h2 id="billing-panel-heading" className="display-sub">
              {activeTier.name}
            </h2>
            {integrationStatus && (
              <span
                className={`status-tag ${
                  integrationStatus.paymentConfigured ? 'status-tag--ok' : 'status-tag--warn'
                }`}
              >
                {integrationStatus.paymentConfigured
                  ? 'Razorpay Live/Test Configured'
                  : 'Gateway Keys Unconfigured'}
              </span>
            )}
          </div>

          <div className="pricing-meta" style={{ marginBlockEnd: '1.25rem' }}>
            <span>
              <strong>Active Rate:</strong> {formatRegionPrice(activeTier.baseInr, region)} (
              {activeTier.cadence})
            </span>
            <span>
              <strong>Revision &amp; Quota Cap:</strong> {activeTier.revisionLimit}
            </span>
            <span>
              <strong>Delivery SLA:</strong> {activeTier.deliverySla}
            </span>
            <span>
              <strong>Verification Boundary:</strong> Paid tiers upgrade only after verified
              payment confirmation or webhook capture.
            </span>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', marginBlockEnd: '1.5rem' }}>
            {PRICING_TIERS.map((tier) => (
              <button
                key={tier.id}
                type="button"
                className={
                  currentPlan === tier.id
                    ? 'btn-editorial btn-compact'
                    : 'btn-editorial-outline btn-compact'
                }
                onClick={() => onOpenBilling(tier.id)}
              >
                {tier.name} ({formatRegionPrice(tier.baseInr, region)})
              </button>
            ))}
          </div>

          {/* Persistent Payment Orders Ledger */}
          <div>
            <h3 style={{ fontSize: '0.96rem', marginBlockEnd: '0.6rem' }}>
              Payment Transaction History ({paymentOrders.length})
            </h3>
            {payError && (
              <div style={{ color: 'var(--status-err)', fontSize: '0.84rem', marginBlockEnd: '0.5rem' }}>
                {payError}
              </div>
            )}
            {paymentOrders.length === 0 ? (
              <p style={{ fontSize: '0.85rem', color: 'var(--text-on-light-muted)' }}>
                No payment orders initiated for this account yet.
              </p>
            ) : (
              <div style={{ display: 'grid', gap: '0.6rem' }}>
                {paymentOrders.map((ord) => (
                  <div
                    key={ord.id}
                    style={{
                      padding: '0.85rem',
                      border: '1px solid var(--hairline-light)',
                      backgroundColor: 'var(--ivory)',
                      display: 'grid',
                      gap: '0.25rem',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '0.88rem' }}>{ord.purposeLabel}</strong>
                      <span
                        className={`status-tag ${
                          ord.status === 'paid'
                            ? 'status-tag--ok'
                            : ord.status === 'failed' || ord.status === 'cancelled'
                            ? 'status-tag--warn'
                            : 'status-tag--accent'
                        }`}
                      >
                        {ord.status.toUpperCase()}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.84rem', color: 'var(--text-on-light-muted)' }}>
                      {ord.currency} {(ord.amountMinor / 100).toFixed(2)} · Order {ord.id}
                      {ord.providerPaymentId ? ` · Txn ${ord.providerPaymentId}` : ''}
                      {ord.refundedAmountMinor > 0
                        ? ` · Refunded: ${ord.currency} ${(ord.refundedAmountMinor / 100).toFixed(2)}`
                        : ''}
                    </div>
                    <div className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
                      {ord.methodSummary || 'Razorpay Checkout'} · {ord.createdAt.slice(0, 10)}
                      {ord.failureReason ? ` · ${ord.failureReason}` : ''}
                    </div>
                    {(ord.status === 'created' || ord.status === 'pending') && (
                      <div style={{ marginTop: '0.3rem' }}>
                        <button
                          type="button"
                          className="btn-outline"
                          style={{ minBlockSize: '30px', fontSize: '0.76rem' }}
                          onClick={async () => {
                            setPayError(null);
                            try {
                              await cancelPaymentOrder(ord.id);
                            } catch (err) {
                              setPayError(
                                err instanceof ApiError ? err.message : 'Unable to cancel order.'
                              );
                            }
                          }}
                        >
                          Cancel Pending Order
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* 17 · Expert Consultations (Real Persistent Slots & Lifecycle) */}
        <section className="folio-panel-sand" aria-labelledby="consultations-panel-heading">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '1rem',
              marginBlockEnd: '1rem',
              flexWrap: 'wrap',
            }}
          >
            <div>
              <h2 id="consultations-panel-heading" className="display-sub">
                Booked Specialist Sessions ({consultations.length})
              </h2>
            </div>
            <button type="button" className="btn-editorial btn-compact" onClick={onOpenConsultation}>
              Reserve Live Slot
            </button>
          </div>

          {consultError && (
            <div style={{ color: 'var(--status-err)', fontSize: '0.84rem', marginBlockEnd: '0.65rem' }}>
              {consultError}
            </div>
          )}

          <div style={{ display: 'grid', gap: '0.85rem' }}>
            {consultations.length === 0 && (
              <p style={{ fontSize: '0.88rem', color: 'var(--text-on-light-muted)' }}>
                No specialist consultations scheduled yet. Reserve a verified availability slot above.
              </p>
            )}
            {consultations.map((con) => {
              const canModify =
                con.status !== 'Cancelled' &&
                con.status !== 'Completed' &&
                con.status !== 'No-show';
              return (
                <div
                  key={con.id}
                  style={{
                    padding: '1rem',
                    backgroundColor: 'var(--ivory)',
                    border: '1px solid var(--hairline-light)',
                    display: 'grid',
                    gap: '0.35rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <strong>{con.serviceName}</strong>
                    <span
                      className={`status-tag ${
                        con.status === 'Confirmed' || con.status === 'Completed'
                          ? 'status-tag--ok'
                          : con.status === 'Cancelled' || con.status === 'Payment Failed'
                          ? 'status-tag--warn'
                          : 'status-tag--accent'
                      }`}
                    >
                      {con.status}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.85rem', color: 'var(--text-on-light-muted)' }}>
                    {con.specialistName} · {con.slotLabel} ({con.timezone || 'IST'})
                  </div>
                  <div className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
                    {con.deliveryWindow} ·{' '}
                    {con.feeInr === 0
                      ? 'Covered by Concierge Scope'
                      : `${con.currency || 'INR'} ${(
                          (con.feeMinor ?? con.feeInr * 100) / 100
                        ).toFixed(2)}`}
                    {con.paymentOrderId ? ` · Order ${con.paymentOrderId.slice(0, 12)}` : ''}
                  </div>
                  {con.notes && (
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-on-light-muted)' }}>
                      {con.notes}
                    </div>
                  )}
                  {canModify && (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '0.5rem',
                        marginTop: '0.35rem',
                        alignItems: 'center',
                      }}
                    >
                      {availableSlots.length > 0 && (
                        <>
                          <select
                            aria-label={`Select new slot to reschedule ${con.serviceName}`}
                            className="field-control"
                            style={{ minBlockSize: '34px', padding: '0.25rem 0.5rem', fontSize: '0.8rem', width: 'auto' }}
                            value={rescheduleTarget[con.id] || ''}
                            onChange={(e) =>
                              setRescheduleTarget((prev) => ({
                                ...prev,
                                [con.id]: e.target.value,
                              }))
                            }
                          >
                            <option value="">Reschedule to slot…</option>
                            {availableSlots
                              .filter((s) => s.id !== con.slotId)
                              .map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.slotLabel}
                                </option>
                              ))}
                          </select>
                          <button
                            type="button"
                            className="btn-outline"
                            style={{ minBlockSize: '34px', fontSize: '0.78rem' }}
                            disabled={!rescheduleTarget[con.id]}
                            onClick={async () => {
                              const targetSlot = rescheduleTarget[con.id];
                              if (!targetSlot) return;
                              setConsultError(null);
                              try {
                                await rescheduleConsultationBooking(con.id, targetSlot);
                              } catch (err) {
                                setConsultError(
                                  err instanceof ApiError
                                    ? err.message
                                    : 'Unable to reschedule booking.'
                                );
                              }
                            }}
                          >
                            Reschedule
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="btn-outline"
                        style={{ minBlockSize: '34px', fontSize: '0.78rem' }}
                        onClick={async () => {
                          setConsultError(null);
                          try {
                            await cancelConsultationBooking(con.id, 'Customer requested cancellation');
                          } catch (err) {
                            setConsultError(
                              err instanceof ApiError ? err.message : 'Unable to cancel booking.'
                            );
                          }
                        }}
                      >
                        Cancel Session
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* 19 · Persistent Support Ticket Desk & Notification Delivery Log */}
      <section className="folio-panel" aria-labelledby="intl-support-heading">
        <div className="studio-split">
          <div>
            <h2 id="intl-support-heading" className="display-sub" style={{ marginBlockEnd: '1rem' }}>
              Multi-Timezone Support Desk
            </h2>

            {ticketError && (
              <div
                role="alert"
                style={{
                  padding: '0.75rem 0.9rem',
                  border: '1px solid var(--status-err)',
                  color: 'var(--status-err)',
                  fontSize: '0.85rem',
                  marginBlockEnd: '1rem',
                }}
              >
                {ticketError}
              </div>
            )}

            <form onSubmit={handleSupportSubmit} noValidate>
              <div className="field-group">
                <label htmlFor="sup-region-select" className="field-label">
                  Regional Support Desk
                </label>
                <select
                  id="sup-region-select"
                  className="field-control"
                  value={supportRegion}
                  onChange={(e) => {
                    const next = e.target.value as MarketRegion;
                    setSupportRegion(next);
                    setRegion(next);
                  }}
                >
                  {(Object.keys(REGION_SUPPORT_META) as MarketRegion[]).map((key) => (
                    <option key={key} value={key}>
                      {REGION_SUPPORT_META[key].label} — {REGION_SUPPORT_META[key].sla}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-grid-2">
                <div className="field-group">
                  <label htmlFor="sup-category" className="field-label">
                    Category
                  </label>
                  <select
                    id="sup-category"
                    className="field-control"
                    value={category}
                    onChange={(e) => setCategory(e.target.value as SupportTicketCategory)}
                  >
                    <option value="general">General</option>
                    <option value="billing">Billing &amp; Refunds</option>
                    <option value="consultation">Consultations</option>
                    <option value="delegation">Specialist Delegation</option>
                    <option value="resume">Resume Extraction</option>
                    <option value="technical">Technical Issue</option>
                  </select>
                </div>

                <div className="field-group">
                  <label htmlFor="sup-priority" className="field-label">
                    Priority
                  </label>
                  <select
                    id="sup-priority"
                    className="field-control"
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as SupportTicketPriority)}
                  >
                    <option value="low">Low</option>
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </div>
              </div>

              <div className="field-group">
                <label htmlFor="sup-topic" className="field-label">
                  Subject
                </label>
                <input
                  id="sup-topic"
                  type="text"
                  className="field-control"
                  required
                  minLength={3}
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                />
              </div>

              <div className="field-group">
                <label htmlFor="sup-msg" className="field-label">
                  Message <span aria-hidden="true">*</span>
                </label>
                <textarea
                  id="sup-msg"
                  className="field-control"
                  required
                  minLength={8}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  data-error="sup-msg-err"
                  placeholder="Describe your request, billing order ID, consultation question, or market check..."
                />
                <div id="sup-msg-err" className="error-msg">
                  Error: Enter at least 8 characters.
                </div>
              </div>

              <button type="submit" className="btn-editorial" disabled={ticketSubmitting}>
                {ticketSubmitting
                  ? 'Saving Ticket…'
                  : `Create Ticket (${REGION_SUPPORT_META[supportRegion].city})`}
              </button>
            </form>
          </div>

          <div style={{ display: 'grid', gap: '1.25rem' }}>
            <div>
              <h3 style={{ fontSize: '1rem', marginBlockEnd: '0.65rem' }}>
                Persistent Support Threads ({supportTickets.length})
              </h3>
              <div style={{ display: 'grid', gap: '0.75rem' }}>
                {supportTickets.length === 0 && (
                  <p style={{ fontSize: '0.85rem', color: 'var(--text-on-light-muted)' }}>
                    No support tickets filed yet.
                  </p>
                )}
                {supportTickets.map((t) => (
                  <div
                    key={t.id}
                    style={{
                      padding: '0.95rem 1rem',
                      border: '1px solid var(--hairline-light)',
                      backgroundColor: 'var(--ivory)',
                      display: 'grid',
                      gap: '0.45rem',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '0.92rem' }}>
                        {t.ticketCode ? `${t.ticketCode} · ` : ''}
                        {t.topic}
                      </strong>
                      <span className="status-tag status-tag--accent">{t.status}</span>
                    </div>
                    <div className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
                      {(t.category || 'general').toUpperCase()} · {(t.priority || 'normal').toUpperCase()} ·{' '}
                      {t.regionLabel}
                    </div>
                    {t.resolutionNotes && (
                      <div style={{ fontSize: '0.82rem', color: 'var(--status-ok)' }}>
                        Resolution: {t.resolutionNotes}
                      </div>
                    )}

                    {/* Message Conversation History */}
                    {t.messages && t.messages.length > 0 ? (
                      <div
                        style={{
                          display: 'grid',
                          gap: '0.35rem',
                          padding: '0.6rem',
                          backgroundColor: 'var(--sand)',
                          fontSize: '0.82rem',
                        }}
                      >
                        {t.messages.map((m) => (
                          <div key={m.id}>
                            <strong>
                              {m.authorName} ({m.authorRole}):
                            </strong>{' '}
                            {m.body}{' '}
                            <span style={{ color: 'var(--text-on-light-muted)', fontSize: '0.74rem' }}>
                              [{m.createdAt.slice(0, 16)}]
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p style={{ fontSize: '0.84rem', color: 'var(--text-on-light-muted)' }}>
                        {t.message}
                      </p>
                    )}

                    {t.status !== 'Closed' && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', marginTop: '0.25rem' }}>
                        <input
                          type="text"
                          aria-label={`Reply to support ticket ${t.topic}`}
                          className="field-control"
                          style={{ minBlockSize: '34px', fontSize: '0.82rem' }}
                          placeholder="Add follow-up message…"
                          value={replyDrafts[t.id] || ''}
                          onChange={(e) =>
                            setReplyDrafts((prev) => ({ ...prev, [t.id]: e.target.value }))
                          }
                        />
                        <button
                          type="button"
                          className="btn-outline"
                          style={{ minBlockSize: '34px', fontSize: '0.78rem' }}
                          onClick={() => void handleReplySubmit(t.id)}
                        >
                          Reply
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div
              style={{
                padding: '1.15rem',
                border: '1px solid var(--hairline-light-strong)',
                backgroundColor: 'rgba(213, 199, 173, 0.25)',
                display: 'grid',
                gap: '0.75rem',
              }}
            >
              <strong style={{ fontSize: '0.95rem' }}>
                Notification Delivery &amp; Data Portability
              </strong>
              <p style={{ fontSize: '0.84rem', color: 'var(--text-on-light-muted)' }}>
                Email delivery:{' '}
                {integrationStatus?.emailConfigured
                  ? 'Resend active.'
                  : 'Resend not configured (notifications recorded in persistent in-app outbox).'}
                {notifications.length > 0
                  ? ` Latest event: ${notifications[0].eventType} (${notifications[0].status}).`
                  : ''}
              </p>
              <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn-editorial-outline btn-compact"
                  onClick={() => {
                    void exportAccountJson();
                  }}
                >
                  Export Data JSON
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
