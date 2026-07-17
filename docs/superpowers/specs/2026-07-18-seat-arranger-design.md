# Seat Arranger Design

## Goal

Build a private event seating backend for offline activities. The system supports five flows:

1. `摆椅子`: build the venue chair layout.
2. `导入客户名单`: import, compare, edit, and export customer data.
3. `排座位`: assign customers to chairs with real-time persistence.
4. `生成签到二维码`: provide a fixed QR code for attendee self check-in and seat lookup.
5. `生成签到表`: export a Word sign-in sheet from the latest assigned seats.

The first implementation uses a Node backend, SQLite database, and a browser-based frontend. It is designed for deployment to a GitHub-backed server later.

## Users And Permissions

The system has two configured accounts.

- `adminA`: full access to all modules.
- `adminB`: can use `导入客户名单`, `排座位`, `生成签到二维码`, and `生成签到表`; cannot use `摆椅子`.

Each account can have only one active session at a time. If another user tries to log in with an already-active account, show:

`目前账号管理员正在使用，请联系管理员`

When `adminB` clicks `摆椅子`, show:

`暂无权限`

## Home Page

The home page presents three primary workflow modules and two low-frequency onsite tools.

Primary modules:

- `摆椅子🔒`
- `导入客户名单`
- `排座位`

Onsite tools:

- `生成签到二维码`
- `生成签到表`

The onsite tools should appear in a less prominent corner/tool area because they are used less often than the primary workflow.

## Module 1: 摆椅子

`摆椅子` creates and edits the venue's chair layout.

When `adminA` clicks `摆椅子` and a layout already exists, show:

`管理员已经摆好了椅子，确定要修改吗？`

The editor has a fixed `LED` block at the top of the canvas. `LED` is not a brush and is not editable in the first version.

The editor uses an Excel-like grid. The left tool panel provides:

- `座位刷`
- `过道刷`
- `橡皮擦`

When `座位刷` is selected, show letter choices `A` through `J`. Each letter has a custom color. Each letter can create at most 30 chairs.

Chair creation rule:

- The user selects a letter, for example `A`.
- The user clicks any empty grid cell.
- The clicked cell becomes the next available chair number for that letter, for example `A1`.
- The next clicked empty grid cell becomes `A2`.
- The system does not auto-fill all 30 chairs.
- The 30 limit only prevents creating more than `A30` for a given letter.

Chair numbering after deletion:

- Prefer filling the lowest missing number when a new chair is created for that letter. For example, if `A8` is deleted, the next new `A` chair becomes `A8`.
- Existing chair labels do not renumber automatically when one chair is deleted.

`过道刷` marks grid cells as aisle cells. Aisles are visual separators and cannot receive customers.

`橡皮擦` clears a grid cell. If clearing a chair that already has a customer assigned later, the system must block deletion or warn clearly before removing the chair assignment.

The saved layout includes:

- Grid dimensions.
- Fixed LED metadata.
- Chair cells with seat code, letter, number, color, row, and column.
- Aisle cells with row and column.

## Module 2: 导入客户名单

This module manages the customer dataset used by seating and check-in.

Template download:

- Provide a CSV template download.
- Template headers:
  - `客户姓名`
  - `手机尾号后四位数（切勿上传完整手机号）`
  - `客户经理名字`

Show this helper text near the upload area:

`客户经理代报名时，请填写客户本人手机尾号后四位，勿填客户经理手机号。`

Supported uploads:

- CSV.
- Excel `.xlsx`.

Import comparison:

- On first upload, preview the parsed customer list and ask for confirmation.
- On later uploads, compare against the latest saved customer list.
- Show the previous upload timestamp in the comparison text.
- Show added customers by name.
- Show removed customers by name.
- If there are no changes, still show a no-change confirmation.

Example confirmation:

`对比上次上传的名单（7月18日22:00），本次上传新增了3个客户名单：A、B、C，删除了1个客户名单：D。请确认。`

After confirmation, replace the stored imported list with the new list while preserving seating/check-in status for customers that still match the same identity.

Identity matching:

- Primary match should use `客户姓名 + 手机尾号后四位数 + 客户经理名字`.
- If a customer's manager or phone tail changes manually, treat it as an edit in the manual management view.

Manual management:

- Show the latest customer list.
- Support adding, deleting, and editing customers.
- Editable fields:
  - Customer name.
  - Phone tail.
  - Manager name.
- Show check-in status:
  - `已签到`
  - `未签到`
- Support search by name, phone tail, and manager.
- Support filtering by check-in status.
- Support exporting current check-in status for onsite reconciliation.

## Module 3: 排座位

This is the core seating assignment module.

Use layout scheme B:

- The canvas takes the primary screen space.
- A narrow manager rail stays on the left.
- Clicking a manager opens a collapsible floating customer panel.
- The customer panel does not permanently shrink the canvas.

Canvas behavior:

- The canvas supports panning by dragging empty canvas space.
- The canvas supports zooming with `+` and `-` buttons. Mouse wheel and trackpad zoom are out of scope for the first version.
- The canvas should preserve latest zoom/pan while the page is open.
- Chair display in this module should be larger than the `摆椅子` placeholder cells so three Chinese characters can be read clearly.
- Seat code spacing should be visually clean.

Manager/customer panel:

- Customers are grouped by manager.
- Clicking a manager opens the list for that manager.
- Provide search inside the customer panel.
- Provide filters for `全部`, `未排座`, and `已排座`.
- Customer rows show:
  - Customer name.
  - `已排座` or `未排座`.
- `已排座` rows are greyed out but still draggable if the operator needs to move them.

Dragging:

- Drag a customer name onto an available chair.
- The customer snaps to that chair.
- Dragging an assigned customer to another chair moves the assignment.
- If the target chair is occupied, the system should either block with a clear message or ask whether to swap. First version should block to reduce mistakes.
- Removing an assignment should be possible from the customer row or the chair.

Real-time persistence:

- Every assignment, move, and removal writes to the database immediately.
- The page shows a lightweight save state, such as `自动保存中` and `已保存`.
- Reopening the page always loads the latest saved assignments.

Manager highlight:

- When a manager is selected, all already-assigned chairs belonging to that manager enter a selected/highlight state on the canvas.
- Highlight effect:
  - Slight scale increase, such as `scale(1.06)`.
  - Semi-transparent overlay on the occupied chair.
  - Brighter border and soft shadow.
  - Other managers' occupied chairs may be visually de-emphasized.
- Switching managers updates the highlight immediately.

## Module 4: 生成签到二维码

This module is available to all admins.

It generates a fixed QR code pointing to a stable public check-in page, for example `/checkin`. The QR code does not change when customer seats change. The check-in page always reads the latest database state.

Check-in page default prompt:

`请输入报名手机尾号后4位`

Check-in lookup flow:

1. Customer scans the QR code.
2. Customer enters the phone tail used during registration.
3. If exactly one customer matches, show that customer's details.
4. If multiple customers match the same phone tail, show a selection list using `客户姓名 - 客户经理`.
5. If no customer matches, offer name lookup.
6. If name lookup has one result, show it.
7. If name lookup has multiple results, show candidates with name, manager, and phone tail.
8. If still no match, show a prompt to contact onsite staff.

Seat display:

- Show customer name.
- Show customer manager.
- Show the seat code.
- Seat code must be visually dominant.
- Seat code card uses the seat letter color as a solid background.
- Seat code text is white and large, for example `A12`.

Check-in confirmation:

- After a customer finds their record, show a `确认签到` button.
- When clicked, update that customer's check-in status to `已签到` in the database.
- The `导入客户名单` module reflects the updated check-in status in real time or on refresh.
- Duplicate confirmation on an already checked-in customer should show that the customer is already checked in, not create duplicate records.

## Module 5: 生成签到表

This module is available to all admins.

It exports a Word document sign-in sheet from the latest assigned seating data.

Rules:

- Only customers with assigned seats appear.
- Empty chairs do not appear.
- Rows sort by seat code in this order:
  - `A1` through `A30`
  - `B1` through `B30`
  - Continue through `J30`
- Columns:
  - `座位号`
  - `客户姓名`
  - `客户经理`
  - `签到`
- The `签到` column body cells are blank for handwritten onsite signatures.

## Data Model

Initial SQLite tables:

- `users`: configured admin accounts and password hashes.
- `sessions`: active login sessions and last heartbeat.
- `layouts`: current chair layout metadata.
- `layout_cells`: grid cells for chairs and aisles.
- `customer_imports`: import batches and timestamps.
- `customers`: latest active customers.
- `seat_assignments`: customer-to-seat assignments.
- `checkins`: check-in status and timestamp.

The first version can keep a single current event. The data model should leave room to add multiple events later.

## Error Handling

- Invalid login shows a generic username/password error.
- Reused active account shows the configured active-session message.
- Unauthorized `摆椅子` access shows `暂无权限`.
- Upload parse errors identify missing required columns.
- Full phone numbers in the phone-tail field should be rejected or warned before confirmation.
- Seat-letter limit errors show that each letter can create at most 30 chairs.
- Assigning to an occupied chair is blocked in the first version.
- Check-in duplicate click shows an already-checked-in state.

## Testing

Manual test paths for the first implementation:

- Login as `adminA`; create and save a chair layout.
- Login as `adminB`; verify `摆椅子` is blocked.
- Upload a first customer list.
- Upload a changed customer list and verify added/removed comparison.
- Manually add/edit/delete a customer.
- Assign customers to chairs and refresh to verify persistence.
- Select a manager and verify canvas highlights that manager's assigned chairs.
- Scan/open check-in page, search by phone tail, confirm check-in, and verify status in customer list.
- Generate Word sign-in sheet and verify sorting and blank signature column.
