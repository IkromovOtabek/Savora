'use client';

import { useActionState } from 'react';
import { useToastOnState } from '@/lib/useToastOnState';
import { createCustomerAction, updateCustomerAction } from '@/app/actions/customers';
import MultiImageUploadField from '@/components/ui/MultiImageUploadField';
import { CUSTOMER_PHOTOS_MAX } from '@/lib/customerPhotos';
import Icon from '@/components/icons/Icon';
import { useDict } from '@/lib/i18n/client';
import SegmentFields from '@/components/tenant/customers/SegmentFields';
import type { SegmentOption } from '@/components/tenant/customers/types';

interface Props {
  mode: 'create' | 'edit';
  returnTo?: string;
  mediaEnabled?: boolean;
  initial?: { id: string; fullName: string; phone: string; address: string; notes: string; photoUrl?: string; photoUrls?: string[] };
  /** Guruh/teg tanlovi (faqat `loyalty.manage` huquqi bo'lsa beriladi; tahrirda — kartochkadagi alohida blok) */
  segments?: { groups: SegmentOption[]; tags: SegmentOption[] };
}

export default function CustomerForm({ mode, initial, returnTo, mediaEnabled, segments }: Props) {
  const action = mode === 'create' ? createCustomerAction : updateCustomerAction;
  const [state, formAction, isPending] = useActionState(action, null);
  useToastOnState(state);
  const d = useDict();
  const f = d.crm.customers.form;

  return (
    <form action={formAction} className="cl-form" aria-label={mode === 'create' ? f.ariaNew : f.ariaEdit}>
      {mode === 'edit' && initial && <input type="hidden" name="customerId" value={initial.id} />}
      {returnTo && <input type="hidden" name="returnTo" value={returnTo} />}

      {state?.error && <div className="auth-alert auth-alert--error" role="alert">{state.error}</div>}
      {state?.success && <div className="auth-alert auth-alert--info" role="status">{state.success}</div>}

      <fieldset className="cl-fsec" disabled={isPending}>
        <legend className="cl-fsec-h"><Icon name="user" size={15} /> {f.mainInfo}</legend>
        <div className="cl-fsec-body">
          <div className="auth-field">
            <label htmlFor="fullName">{f.fullName}</label>
            <input id="fullName" name="fullName" type="text" required defaultValue={initial?.fullName} autoComplete="name" />
          </div>
          <div className="auth-field">
            <label htmlFor="phone">{f.phone}</label>
            <input id="phone" name="phone" type="tel" required defaultValue={initial?.phone} placeholder="+998 99 000 00 00" inputMode="tel" autoComplete="tel" />
          </div>
        </div>
      </fieldset>

      <fieldset className="cl-fsec" disabled={isPending}>
        <legend className="cl-fsec-h"><Icon name="map" size={15} /> {f.extra}</legend>
        <div className="cl-fsec-body">
          <div className="auth-field">
            <label htmlFor="address">{d.crm.customers.address}</label>
            <input id="address" name="address" type="text" defaultValue={initial?.address} autoComplete="street-address" />
          </div>
          <div className="auth-field">
            <label htmlFor="notes">{d.common.note}</label>
            <textarea id="notes" name="notes" rows={3} defaultValue={initial?.notes} className="text-area" />
          </div>
        </div>
      </fieldset>

      {segments && (segments.groups.length > 0 || segments.tags.length > 0) && (
        <fieldset className="cl-fsec" disabled={isPending}>
          <legend className="cl-fsec-h"><Icon name="users" size={15} /> {d.customerCrm.assign.title}</legend>
          <div className="cl-fsec-body">
            <SegmentFields groups={segments.groups} tags={segments.tags} disabled={isPending} idPrefix="cf" />
          </div>
        </fieldset>
      )}

      {mediaEnabled && (
        <fieldset className="cl-fsec" disabled={isPending}>
          <legend className="cl-fsec-h"><Icon name="camera" size={15} /> {f.photo}</legend>
          <div className="cl-fsec-body">
            {/* 5 tagacha rasm: yuz, pasport, hujjatlar */}
            <MultiImageUploadField defaultValue={initial?.photoUrls?.length ? initial.photoUrls : initial?.photoUrl ? [initial.photoUrl] : []} max={CUSTOMER_PHOTOS_MAX} disabled={isPending} />
          </div>
        </fieldset>
      )}

      <div className="cl-form-bar">
        <button type="submit" className="btn btn-primary btn-lg" disabled={isPending}>
          {isPending ? d.common.saving : mode === 'create' ? f.submitCreate : d.common.save}
        </button>
      </div>
    </form>
  );
}
