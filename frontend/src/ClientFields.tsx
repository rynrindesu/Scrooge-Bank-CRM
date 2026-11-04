import type { ReactNode } from 'react'
import { Field, Input, Select } from './ui'
import { CountryInput } from './CountryInput'
import { PhoneInput } from './PhoneInput'

// Shared by the create and edit forms so both apply the same client-side rules.
export const clientOptions: Record<string, string[]> = {
  identityType: ['NRIC', 'Passport'],
  gender: ['Male', 'Female', 'Non-binary', 'Prefer not to say'],
  employmentStatus: ['Employed', 'Self-Employed', 'Unemployed', 'Retired', 'Student'],
  sourceOfIncome: ['Salary', 'Business Income', 'Investments', 'Pension', 'Family Support'],
  annualIncomeBracket: ['Below SGD 30,000', 'SGD 30,000–49,999', 'SGD 50,000–74,999', 'SGD 75,000–99,999', 'SGD 100,000–149,999', 'SGD 150,000 and above']
}
type FieldSpec = [string, string, number, boolean?, string?]
export const clientSections: { title: string; fields: FieldSpec[] }[] = [
  { title: 'Personal information', fields: [
    ['fullName', 'Full name', 200], ['firstName', 'First name', 50, true], ['lastName', 'Last name', 50, true],
    ['dateOfBirth', 'Date of birth', 10, false, 'date'], ['gender', 'Gender', 30],
    ['countryOfBirth', 'Country of birth', 100, true], ['nationality', 'Nationality', 50, true]
  ] },
  { title: 'Contact and address', fields: [
    ['email', 'Email', 254, false, 'email'], ['phoneNumber', 'Phone number', 30, false, 'tel'],
    ['address', 'Address', 100], ['city', 'City', 50], ['state', 'State', 50],
    ['country', 'Country', 50], ['postalCode', 'Postal code', 10]
  ] },
  { title: 'Employment and income', fields: [
    ['employmentStatus', 'Employment status', 30], ['occupation', 'Occupation', 50, true],
    ['employerName', 'Employer name', 100, true], ['sourceOfIncome', 'Source of income', 30],
    ['annualIncomeBracket', 'Annual income bracket', 50]
  ] },
  { title: 'Identity document', fields: [
    ['identityType', 'Document type', 20], ['identityNumber', 'Identity number', 32],
    ['expiryDate', 'Expiry date', 10, true, 'date']
  ] }
]

// Typed or chosen from the shared country list; client-service stores the list name.
export const COUNTRY_FIELDS = ['countryOfBirth', 'nationality', 'country']

// Shown in capitals while typing; client-service stores names in capitals, as on the ID.
const NAME_FIELDS = ['fullName', 'firstName', 'lastName']

export type FieldIssue = { field: string; issue: string }

export function ClientFields({ values, onChange, details, readOnly = [], omit = [], hints = {}, sectionExtra }: {
  values: Record<string, string>
  onChange: (field: string, value: string) => void
  details: FieldIssue[]
  readOnly?: string[]
  omit?: string[]
  // Replaces a field's hint (e.g. extraction confidence on the onboarding review).
  hints?: Record<string, string>
  sectionExtra?: (title: string) => ReactNode
}) {
  const employed = ['Employed', 'Self-Employed'].includes(values.employmentStatus)
  function required(key: string, optional = false) {
    if (key === 'nationality') return true
    if (key === 'occupation' || key === 'employerName') return employed
    return !optional
  }

  return <>
    {clientSections.filter(section => section.fields.some(([key]) => !omit.includes(key)) || sectionExtra?.(section.title))
      .map(section => <section key={section.title} className="border border-line">
      <h2 className="font-mono text-xs uppercase tracking-wider bg-panel-2 border-b border-line px-4 py-3">{section.title}</h2>
      <div className="grid sm:grid-cols-2 gap-4 p-4">
        {section.fields.filter(([key]) => !omit.includes(key) && !(key === 'expiryDate' && values.identityType === 'NRIC')).map(([key, label, max, optional, type]) => {
          const locked = readOnly.includes(key)
          if (key === 'phoneNumber' && !locked) return <div key={key}>
            <PhoneInput name={key} label={`${label}${required(key, optional) ? ' *' : ''}`} hint={hints[key]} value={values[key] ?? ''}
              required={required(key, optional)} invalid={details.some(detail => detail.field === key)} onChange={value => onChange(key, value)} />
            {details.filter(detail => detail.field === key).map(detail => <p key={detail.issue} className="text-xs text-danger mt-1">{detail.issue}</p>)}
          </div>
          return <div key={key}>
            <Field label={`${label}${required(key, optional) && !locked ? ' *' : ''}`} hint={hints[key] ?? (locked ? 'Cannot be changed' : key === 'dateOfBirth' ? 'Age 18–100' : undefined)}>
              {COUNTRY_FIELDS.includes(key) && !locked ? <CountryInput name={key} value={values[key] ?? ''} required={required(key, optional)}
                invalid={details.some(detail => detail.field === key)} onChange={value => onChange(key, value)} />
              : clientOptions[key] && !locked ? <Select name={key} value={values[key]} required={required(key, optional)} aria-invalid={details.some(detail => detail.field === key)} onChange={event => onChange(key, event.target.value)}>
                <option value="">Select…</option>{clientOptions[key].map(value => <option key={value}>{value}</option>)}
              </Select> : <Input name={key} type={type || 'text'} value={values[key]} maxLength={max} readOnly={locked}
                className={NAME_FIELDS.includes(key) ? 'uppercase' : undefined} required={!locked && required(key, optional)} aria-invalid={details.some(detail => detail.field === key)}
                onChange={event => onChange(key, event.target.value)} />}
            </Field>
            {details.filter(detail => detail.field === key).map(detail => <p key={detail.issue} className="text-xs text-danger mt-1">{detail.issue}</p>)}
          </div>
        })}
        {sectionExtra?.(section.title)}
      </div>
    </section>)}
  </>
}
