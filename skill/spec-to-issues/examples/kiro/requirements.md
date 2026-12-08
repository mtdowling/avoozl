# Requirements Document

## Introduction

Uploaded files get a size limit and a clear error.

## Requirements

### Requirement 1: Size limit

**User Story:** As an operator, I want uploads capped at a size I choose,
so that one file can't fill the disk.

#### Acceptance Criteria

1. THE Upload_Service SHALL read the limit from `UPLOAD_MAX_BYTES`, with a
   default of 10 MB.
2. WHEN an upload is larger than the limit, THE Upload_Service SHALL stop
   reading it and store nothing.

### Requirement 2: Error message

**User Story:** As a user, I want to know why my upload failed, so that I
can retry with a smaller file.

#### Acceptance Criteria

1. WHEN an upload is refused for size, THE Upload_Service SHALL answer 413
   with the limit in the message.
