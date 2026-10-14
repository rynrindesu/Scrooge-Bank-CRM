'use strict';

const shared = require('@crm/shared');

const SUMMARY_COLUMNS = `
  client_id AS "clientId",
  full_name AS "fullName",
  assigned_agent_id AS "assignedAgentId",
  email,
  phone_number AS "phoneNumber",
  status,
  verification_status AS "verificationStatus",
  created_at AS "createdAt"
`;

const PROFILE_COLUMNS = `
  ${SUMMARY_COLUMNS},
  first_name AS "firstName",
  last_name AS "lastName",
  created_by AS "createdBy",
  onboarding_job_id AS "onboardingJobId",
  identity_type AS "identityType",
  identity_number AS "identityNumber",
  date_of_birth::text AS "dateOfBirth",
  gender,
  country_of_birth AS "countryOfBirth",
  nationality,
  address,
  city,
  state,
  country,
  postal_code AS "postalCode",
  employment_status AS "employmentStatus",
  occupation,
  employer_name AS "employerName",
  source_of_income AS "sourceOfIncome",
  annual_income_bracket AS "annualIncomeBracket",
  updated_at AS "updatedAt"
`;

function createClients(db = shared) {
  async function listAssigned(agentId, { page, pageSize }) {
    return db.withTransaction(async tx => {
      const offset = (page - 1) * pageSize;
      const { rows } = await tx.query(
        `SELECT ${SUMMARY_COLUMNS}
         FROM clients.client
         WHERE assigned_agent_id = $1 AND status = 'Active'
         ORDER BY created_at DESC, client_id DESC
         LIMIT $2 OFFSET $3
         FOR SHARE`,
        [agentId, pageSize, offset]
      );

      const { rows: totals } = await tx.query(
        `SELECT COUNT(*) AS total
         FROM clients.client
         WHERE assigned_agent_id = $1 AND status = 'Active'`,
        [agentId]
      );

      // Audit the collection read, including empty pages, without personal data.
      // Row locks keep returned clients' assignments stable until the audit commits.
      await shared.writeAudit(tx, {
        crudAction: 'Read',
        entityId: 'clients:list',
        agentId,
        afterValue: { page, pageSize }
      });

      return {
        items: rows,
        page,
        pageSize,
        totalItems: Number(totals[0].total)
      };
    });
  }

  async function getAssigned(agentId, clientId) {
    return db.withTransaction(async (tx) => {
      const { rows } = await tx.query(
        `SELECT ${PROFILE_COLUMNS}
         FROM clients.client
         WHERE client_id = $1 AND assigned_agent_id = $2
         FOR SHARE`,
        [clientId, agentId]
      );
      const client = rows[0];
      if (!client) throw new shared.AppError('NOT_FOUND', 'Client not found');

      // Keep the assignment stable until the Read audit commits.
      await shared.writeAudit(tx, {
        crudAction: 'Read',
        entityId: client.clientId,
        agentId
      });
      return client;
    });
  }

  return { listAssigned, getAssigned };
}

module.exports = { createClients };
