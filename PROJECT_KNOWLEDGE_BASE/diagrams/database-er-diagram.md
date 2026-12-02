# Database Entity-Relationship Diagram

> **Confidence:** High — Derived directly from `prisma/schema.prisma` (lines 14–266).  
> Dashed relationships indicate **logical/string foreign references without database `@relation` foreign keys** (`DocumentMemory` and `UsageLedger`).

```mermaid
erDiagram
    Organization ||--o{ OrganizationMember : has
    User ||--o{ OrganizationMember : joins
    Organization ||--o{ Template : owns
    Organization ||--o{ Job : owns
    Organization ||--o{ ApiKey : issues
    Organization ||--o{ Webhook : registers
    Organization ||--o{ AuditLog : records
    Organization ||--o{ Subscription : holds

    User ||--o{ Job : submits
    User ||--o{ AuditLog : performs
    GuestSession ||--o{ Job : submits
    Template ||--o{ Job : structures

    Plan ||--|| PlanLimit : defines
    Plan ||--o{ Subscription : governs

    Organization ||..o{ DocumentMemory : "logical organizationId (no FK)"
    Template ||..o{ DocumentMemory : "logical templateId (no FK)"
    Organization ||..o{ UsageLedger : "logical organizationId (no FK)"
    Template ||..o{ UsageLedger : "logical templateId (no FK)"
    Job ||..o{ UsageLedger : "logical jobId (no FK)"
    User ||..o{ UsageLedger : "logical userId (no FK)"

    Organization {
        string id PK
        string name
        string status
        int retentionDays
        datetime createdAt
        datetime updatedAt
    }

    User {
        string id PK
        string email UK
        string name
        string passwordHash
        string status
        int freeJobsUsed
        datetime createdAt
        datetime updatedAt
    }

    OrganizationMember {
        string id PK
        string organizationId FK
        string userId FK
        string role
        datetime createdAt
    }

    GuestSession {
        string id PK
        string deviceFingerprint UK
        int usedJobs
        datetime createdAt
        datetime lastSeenAt
    }

    Template {
        string id PK
        string organizationId FK
        string name
        string documentType
        string fieldsJson
        string instructions
        boolean isPublished
        int version
        string extractionRulesJson
        string primaryModel
        string fallbackModelsJson
        datetime createdAt
        datetime updatedAt
    }

    Job {
        string id PK
        string organizationId FK
        string userId FK
        string guestSessionId FK
        string templateId FK
        string channel
        string mode
        string fileName
        int fileSize
        string mimeType
        string storageKey
        string status
        string stage
        int pageCount
        int billablePages
        string classificationJson
        string previewMarkdown
        string detectedFieldsJson
        string selectedFieldsJson
        string extractedJson
        string validationJson
        string confidenceJson
        string ocrEngine
        string llmModelUsed
        int llmTokensIn
        int llmTokensOut
        boolean usedFallback
        string customFieldAttemptsJson
        string webhookOverrideUrl
        string errorMessage
        string errorCode
        datetime originalDeletedAt
        datetime retentionUntil
        int totalProcessingMs
        datetime createdAt
        datetime completedAt
    }

    ApiKey {
        string id PK
        string organizationId FK
        string keyPrefix
        string secretHash
        string name
        string scopes
        string status
        datetime expiresAt
        datetime lastUsedAt
        datetime createdAt
    }

    Webhook {
        string id PK
        string organizationId FK
        string url
        string secret
        string events
        string status
        datetime lastTriggeredAt
        int lastResponseCode
        datetime createdAt
    }

    AuditLog {
        string id PK
        string organizationId FK
        string actorId FK
        string actorType
        string action
        string resourceType
        string resourceId
        string metadataJson
        datetime timestamp
    }

    DocumentMemory {
        string id PK
        string organizationId
        string templateId
        string fingerprint
        string docType
        string labelMapJson
        string rulesJson
        int successCount
        int failCount
        datetime lastSeenAt
        datetime createdAt
    }

    UsageLedger {
        string id PK
        string organizationId
        string userId
        string templateId
        string jobId
        int billablePages
        string tierMixJson
        string modelUsed
        float costInrEstimate
        datetime createdAt
    }

    Plan {
        string id PK
        string code UK
        string name
        datetime createdAt
    }

    PlanLimit {
        string id PK
        string planId UK
        int maxPagesPerJob
        int maxFileBytes
        int maxJobsLifetime
        int maxPagesMonth
        float cameraPageMultiplier
        int priceInrPaise
        int pagesGranted
    }

    Subscription {
        string id PK
        string organizationId FK
        string planId FK
        string status
        string razorpayOrderId
        string razorpayPaymentId
        string razorpaySignature
        datetime currentPeriodEnd
        int pagesRemainingMonth
        datetime createdAt
        datetime updatedAt
    }
```
