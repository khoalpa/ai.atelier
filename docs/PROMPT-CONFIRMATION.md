# Xác nhận prompt trước khi chạy

Mỗi tác vụ có dùng prompt mở hộp **Xác nhận prompt** trước khi chạy. Hộp này liệt kê
mọi nội dung có thể gửi tới model: prompt, negative prompt, tên model và số token
đếm bằng tokenizer thật. Có thể sửa từng nội dung, khôi phục riêng từng ô, rồi chọn
**Xác nhận và chạy** hoặc **Quay lại**.

## Tác vụ và các bước

| Tác vụ | Bước hiển thị |
|---|---|
| Xóa vật thể | Prompt tạo ảnh, hoặc nội dung **Khôi phục vùng người** |
| Thay trang phục bằng mô tả | Mô tả trang phục mới, kể cả lớp vải xanh navy |
| Thay trang phục theo ảnh, hàng loạt, chạy lại ảnh cần sửa | IDM-VTON: người mặc và ảnh trang phục mẫu. Sửa đường biên trang phục khi bật tinh chỉnh |
| Sửa chi tiết cơ thể, Tái tạo cơ thể | Prompt theo bộ phận; thêm bước tinh chỉnh cấu trúc khi model hỗ trợ |
| Sửa khuôn mặt | Sửa khuôn mặt |
| Ảnh mới | Mô tả ảnh. SD3.5 có thêm nội dung thử lại khi lỗi hình dáng |
| Hoàn thiện ảnh mới | Tăng chi tiết |
| Mở rộng ảnh | Mở rộng khung hình, sửa đường nối, tăng chi tiết, phục hồi vải (theo thiết lập) |
| Trang điểm bằng AI, So sánh trang điểm | Một nội dung cho mỗi phong cách dùng AI |
| Sửa da bằng AI | Sửa da |

Tác vụ không gửi prompt chạy thẳng: phóng lớn 2×, cải thiện nhẹ, làm mịn da, xóa
bằng Big-LaMa hoặc lấp cục bộ, đổi biểu cảm, trang điểm phủ màu, CatVTON khi tắt
tinh chỉnh đường biên.

Tên bộ phận trong prompt cơ thể lấy từ ID tiếng Anh: `left_hand` thành “left hand”. Khi
thêm bộ phận mới, hãy đặt ID bằng tiếng Anh; tên hiển thị tiếng Việt không gửi tới model.

## Quy tắc

- Nội dung đã sửa chỉ dùng cho lần chạy đó. Catalog và ô nhập ban đầu giữ nguyên.
- Bước có điều kiện ghi rõ khi nào mới chạy.
- Câu an toàn nội dung hiển thị riêng, không sửa được và luôn được gửi kèm.
- **Khôi phục vùng người** sửa được cả prompt và negative prompt. Khi nội dung khác bản gốc, dịch vụ AI
  luôn thêm câu giữ trang phục ở đầu cả hai ô, và từ chối nội dung làm hở hoặc bỏ trang phục
  (`services/ai/prompting/clothing_guard.py`). PowerPaint chạy không có bộ lọc ảnh nên không bỏ bước này.
- Khi tự thử lại, hệ thống chỉ đổi seed hoặc dùng bước dự phòng có trong danh sách.
- Một lô ảnh xác nhận một lần. Chạy tiếp tác vụ bị gián đoạn dùng lại nội dung đã xác nhận.
- Áp dụng ngay sau khi xem thử không hỏi lại nếu thiết lập và nội dung giữ nguyên; đổi seed không tính là đổi thiết lập.
- Hoàn thiện một bố cục là lần chạy mới nên cần xác nhận riêng.
- Nếu ảnh, vùng chọn, model hoặc thiết lập thay đổi trong lúc xem, phải xác nhận lại.
- Nội dung vượt giới hạn token không chạy được. Riêng PowerPaint tự cắt phần cuối, và hộp thoại ghi rõ điều đó.

Chỉ dẫn gửi cho trợ lý AI viết mô tả không nằm trong hộp này. Văn bản trợ lý viết ra
vẫn hiển thị nếu được dùng để tạo ảnh.

## Cách hoạt động

`POST /api/prompt-plan` nhận `{task, request}` và trả danh sách bước mà không nạp
model tạo ảnh. Mỗi mô-đun tác vụ mô tả nội dung của mình bằng `define`; danh sách
xem trước (`services/ai/tasks/prompt_plan.py`) và lượt chạy dùng chung mô tả đó.

Yêu cầu chạy gửi kèm:

```json
{"confirmedPrompts": {"version": 1, "steps": {"main": {"prompt": "…", "negativePrompt": "…"}}}}
```

`services/ai/prompting/confirmation.py` lấy nội dung cho từng bước và kiểm tra lại
ngay trước khi gọi model. Nếu có văn bản chưa được xác nhận, tác vụ dừng và báo lỗi.
Tác vụ đã lưu theo dạng cũ `{prompt, negativePrompt}` vẫn chạy tiếp được. Benchmark
và lời gọi API trực tiếp không có `confirmedPrompts` thì không bị kiểm tra.

Khi thêm một bước tạo ảnh mới: mô tả bước bằng `define`, đưa vào `prompt_plan.py`,
lấy nội dung bằng `resolve` và gọi model qua `traced_pipeline_call`. Màn hình gọi
`PromptConfirmation.review(task, request, options)` trước khi chạy;
`tests/prompt-tasks.test.js` báo lỗi nếu thiếu bước này.
