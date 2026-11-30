export const CONTACT_RECORDS_PAGE_ID = 'customerContacts' as const;
export const FOLLOW_UPS_PAGE_ID = 'followUps' as const;
export const CONTACT_RECORD_REPORTS_PAGE_ID = 'contactRecordReports' as const;

export const CONTACT_RECORDS_RESOURCE = {
  type: 'composite',
  id: 'customerContactRecords',
} as const;

export const CONTACT_RECORDS_PATH = '/contact-records';
export const FOLLOW_UPS_PATH = '/follow-ups';
export const CONTACT_RECORD_REPORTS_PATH = '/contact-record-reports';
