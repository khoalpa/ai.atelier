# AI Atelier

AI Atelier là studio chỉnh sửa và tạo ảnh chạy hoàn toàn trên máy Windows. Ứng dụng kết hợp trình sửa ảnh thủ công, các workflow AI và hàng đợi tác vụ bền vững trong một giao diện web cục bộ. Ảnh, model và metadata vận hành không được gửi ra dịch vụ bên ngoài.

Phiên bản hiện tại: **3.3.1 — Chế độ chỉnh sửa, xem trước trang phục và thời gian chờ**.

## Những thay đổi trong bản 3.3.1

- **Cơ bản** ẩn các bảng tham số nâng cao. Chuyển sang **Nâng cao** để chỉnh model, seed hoặc LoRA. Đổi chế độ giữ nguyên thông số, lịch sử xóa và các nút hủy, tiếp tục.
- Ảnh tham chiếu trang phục và ô hiển thị vùng bảo vệ dùng hai mã riêng.
- Khi tính thời gian chờ, thời gian đã chạy chỉ được trừ cho ảnh đang xử lý. Các ảnh chưa bắt đầu vẫn được tính đủ thời gian dự kiến.

### Kiểm tra hiệu năng và chất lượng

Chạy từ thư mục dự án trong PowerShell trên máy đã cài môi trường AI và các model.

```powershell
.venv-sam2/Scripts/python.exe -X utf8 scripts/benchmark-models.py --versioned
.venv-sam2/Scripts/python.exe -X utf8 scripts/recheck-geometry.py
```

- Báo cáo `workspace/diagnostics/models-3.3.1.html` ghi trung vị ba lượt sau một lượt làm nóng. Phép đo thành phần chỉ phản ánh đầu vào thử nghiệm. Với LivePortrait, bộ nhớ đỉnh bao gồm các thành phần đã nạp cùng lúc. Chạy lại sẽ cập nhật báo cáo cùng phiên bản.
- Tệp `workspace/diagnostics/sd35-angle/quality-3.3.1.csv` đối chiếu cảnh báo hình học trên 12 ảnh đã lưu với nhận xét có mã SHA-256 trùng khớp. Dùng lệnh tạo bộ ảnh SD 3.5 bên dưới nếu chưa có dữ liệu.

## Những thay đổi trong bản 3.3.0

- **Hàng đợi** lấy thông tin lập lịch trực tiếp từ SQLite. Khi tính thời gian chờ, ứng dụng lấy tối đa 10 mẫu cùng loại trong 100 lô hoàn tất gần đây. Khi không đủ dữ liệu, thời gian chờ có thể chưa hiển thị.
- **Phục hồi** kiểm tra tiến trình giữ hàng đợi trước khi tiếp quản. Nếu máy chủ AI chưa nhận diện được mã đã gửi, ứng dụng tra lại trạng thái có giới hạn. Khi vẫn không xác nhận được kết quả, hàng đợi tạm dừng để tránh tạo ảnh trùng. Kiểm tra kết quả đã lưu trước khi tạo lô mới. Chạy `node --test tests/queue-crash.test.js tests/workflow-executor.test.js` để thử phục hồi với dịch vụ AI giả lập.
- **Hoạt động** hỗ trợ tìm tiếng Việt không dấu theo mã, ảnh, seed và nội dung lỗi. Chọn **Lỗi** để chỉ xem tác vụ thất bại. **Xóa bộ lọc** đưa danh sách về trạng thái ban đầu. Nút **Xóa** trên mỗi thẻ xóa một tác vụ hoặc một lô; **Xóa lịch sử…** xóa hàng loạt theo loại và thời gian. Ảnh đã tạo luôn được giữ, nhưng lịch sử đã xóa không khôi phục được.
- **Đo hiệu năng** bằng `.\.venv-sam2\Scripts\python.exe scripts/benchmark-enhancement.py` khi GPU CUDA đang rảnh. Kết quả nằm trong `workspace/diagnostics/enhancement-benchmark.json`. Công cụ chạy RealESRGAN x2 trên ba ảnh tổng hợp giảm từ 512 xuống 256 px, khởi động một lần và đo ba lượt mỗi ảnh. Thời gian GPU cộng các lần chạy mạng trên từng ô ảnh. Thời gian toàn lượt gồm kiểm tra và nạp model. VRAM là bộ nhớ đỉnh do PyTorch cấp phát trong tiến trình đo. PSNR cao hơn và MAE thấp hơn cho biết ảnh gần bản gốc hơn theo điểm ảnh.

## Benchmark các model cục bộ

Khi GPU rảnh, chạy từ thư mục dự án trong PowerShell. Công cụ dùng dữ liệu mẫu, trọng số đã cài và Ollama trên máy. Florence-2 dùng bộ thư viện riêng trong `workspace/runtime/florence-449`. Nếu thư mục này chưa có, chuẩn bị một lần bằng lệnh đầu.

```powershell
.\.venv-sam2\Scripts\python.exe -m pip install --no-deps --target workspace/runtime/florence-449 transformers==4.49.0 tokenizers==0.21.4 huggingface-hub==0.34.6
.\.venv-sam2\Scripts\python.exe -X utf8 scripts/benchmark-models.py
```

Có thể thêm các mã model cách nhau bằng dấu cách để đo lại riêng từng mục, ví dụ `sam2-tiny yolo11-pose`. Lượt đo riêng giữ kết quả của các mục khác. Dùng `--report` để kiểm tra và dựng lại báo cáo HTML từ `workspace/diagnostics/models-benchmark.json`. Mã thoát khác 0 nếu thiếu phép đo hoặc còn lỗi.

Báo cáo đo từng model hoặc thành phần theo cấu hình ghi ở từng dòng. Mạng khuếch tán dùng tensor mô phỏng, một bước mỗi lượt. Với Chroma và Qwen Image, cần đủ RAM để chuyển từng phần trọng số sang GPU. Ollama dùng hai model đã cài `llava:7b` và `qwen3:4b`. Kết quả không đánh giá chất lượng thẩm mỹ hay thời gian của toàn bộ workflow.

## Kiểm tra workflow bằng ảnh mẫu

- SD 3.5 dùng 28 bước và bật hỗ trợ hình học SLG trong benchmark. Studio bật tùy chọn này khi chọn SD 3.5. Có thể tắt trong Thiết lập nâng cao để so sánh với cùng seed.
- Dùng `scripts/benchmark-workflows.py --geometry` để tạo 12 ảnh với bốn mô tả và các seed 4242, 17, 9031. Xem `workspace/diagnostics/sd35-angle/index.html`. Thêm tên nhóm như `--geometry chair glasses` để đo lại hai nhóm. Đánh giá thủ công chỉ hiển thị khi SHA-256 khớp với ảnh đã xem.
- Trong Thiết lập nâng cao, bật kiểm tra vật thể SD 3.5 để phát hiện dấu hiệu cắt khung trên nền đơn giản và một số lỗi quai ấm đỏ, chân ghế, cặp bánh xe, cầu kính, tròng và càng kính. Với ghế và kính, bộ kiểm tra còn ước lượng góc nhìn từ độ đối xứng và vị trí các chi tiết. Phép kiểm tra dùng đường biên, khoảng trống và độ tương phản nên có thể bỏ sót hoặc cảnh báo nhầm. Ảnh cận cảnh và các yêu cầu ngoài nhóm hỗ trợ được bỏ qua. Tắt bằng `geometryGuard: false` nếu cần giữ nguyên seed. Khi có cảnh báo, Studio thử thêm tối đa hai seed và bổ sung mô tả bố cục nếu còn đủ ngân sách token. Mở chi tiết trên thẻ kết quả để xem từng seed. Lịch sử trong `geometry.attempts` lưu mô tả thực tế và lỗi của từng lượt.
- Khi chuyển từng nhóm trọng số Qwen, chế độ `ATELIER_ENCODER_DISK=auto` ưu tiên đọc bộ mã hóa văn bản trực tiếp từ các tệp safetensors gốc. Nếu chỉ mục không khớp, ứng dụng dùng cơ chế lưu tạm trong `workspace/runtime/encoder-*` khi ổ đĩa còn dư trên 20 GiB sau khi trừ dung lượng trọng số. Đặt `ATELIER_ENCODER_DISK=1` để thử đường lưu tạm hoặc `ATELIER_ENCODER_DISK=0` để giữ bộ mã hóa trong RAM. Đặt `ATELIER_STREAM_OFFLOAD=0` nếu cần tắt chuyển trọng số bằng CUDA stream.
- Phép thử xóa vật thể dùng mặt nạ Florence, bật xóa viền và xóa bóng tiếp xúc. Tùy chọn xóa bóng và nối mép bàn trong Studio mặc định tắt. Khi bật, ứng dụng có thể hiệu chỉnh ánh sáng ngoài vùng chọn tối đa 256 px dưới mép bàn và nối đường biên tối đa 48 px phía trên. Qua API cần bật cả `removeContactShadow` và `repairContactEdge` để nối mép. Nếu có hiệu chỉnh, `object_mask.png` lưu vùng xóa ban đầu và `editable_mask.png` lưu tổng vùng cho phép sửa. Kiểm tra ảnh ở kích thước thật trước khi sử dụng.

Dùng GPU CUDA khi không có tác vụ người dùng. Lệnh đầu chạy các luồng tạo và sửa ảnh, lệnh sau kiểm tra các tệp PNG và dựng lại báo cáo từ kết quả đã lưu.

```powershell
.\.venv-sam2\Scripts\python.exe -X utf8 scripts/benchmark-workflows.py --all
.\.venv-sam2\Scripts\python.exe -X utf8 scripts/benchmark-workflows.py --report
```

- Xem ảnh tại `workspace/diagnostics/workflows/index.html` và thông số tại `summary.json` trong cùng thư mục. Báo cáo lưu riêng kết quả từng lượt. Mỗi lần chạy lại một trường hợp sẽ cập nhật kết quả tương ứng.
- Chạy riêng bằng cách thay `--all` bằng tên trường hợp. Các lựa chọn gồm `sd35`, `realvis`, `idm`, `klein`, `chroma`, `depth`, `florence`, `face`, `regenerate`, `makeup`, `compare`, `enhance`, `catvton`, `batch`, `anatomy`, `outpaint`, `inpaint`. Chạy `florence` trước `inpaint` để tạo mặt nạ chiếc bình. Các lượt sửa vùng Qwen dùng chung pipeline khi chạy cùng tiến trình. Phép thử giữ cả ảnh dưới ngưỡng đánh giá trong lô CatVTON.
- Studio cho phép CLIP trong ba luồng tạo ảnh SD 3.5 Medium, RealVis XL và thử đồ IDM-VTON. Hai tuyến ControlNet cũ vẫn tắt. Giữ thư mục `_runs` để đối chiếu pixel khi dựng lại báo cáo. Với RealVis XL, công cụ đọc số kênh UNet từ header safetensors, sau đó dùng cấu hình SDXL cục bộ. SD3.5 chọn BF16 trên GPU hỗ trợ, FP32 trên thiết bị còn lại.
- Florence-2 chạy trong tiến trình riêng dùng Transformers 4.49.0. Dùng `scripts/setup-florence.ps1` nếu chuyển sang máy mới. Tiến trình chính tiếp tục sử dụng thư viện của ứng dụng. Khi đo, VRAM của tiến trình con không được cộng vào VRAM của tiến trình chính.
- Qwen và Chroma chọn chế độ chuyển trọng số dựa vào VRAM trống và kích thước model. Bộ nhớ hệ thống cần đủ cho trọng số được chuyển sang CPU. Thời gian từng lượt bao gồm các bước chuẩn bị và xuất ảnh. Trên Windows, `seconds` loại thời gian ngủ, `wallSeconds` giữ tổng thời gian. Mỗi trường hợp chỉ chạy một lượt, dùng để chẩn đoán.

## Cấu hình prompt và thư viện

Nhân vật, bàn tay, trang điểm, phục hồi da, IDM-VTON và bố cục ảnh mới đọc chung `workspace/prompts.json`. `featurePresets` chứa preset tích hợp và bảng mô tả; `runtimePresets` chứa các mức chất lượng và tham số dự phòng. Tệp `app/makeup-styles.json` cũ đã được chuyển vào catalog. Thư viện cá nhân cũng nằm trong `personalLibraries` của `workspace/prompts.json` (makeup, character, export, color). Các màn lưu mẫu hiện có ghi vào nhóm tương ứng; cấu hình bộ phận nằm ở `featurePresets["anatomy.parts"]`, preset và hướng dẫn trình ghép prompt nằm trong cùng catalog. Tệp cũ đã được sao lưu khi chuyển đổi. Prompt, seed và đầu vào benchmark nằm trong `tests/fixtures/prompt-benchmarks.json`.

Lần chạy đầu trên máy mới, ứng dụng tạo `workspace/prompts.json` từ `packages/prompting/default-catalog.json`; tệp đã có không bị ghi đè. Gói phát hành cũng dùng bản mặc định này, không lấy prompt riêng và thư viện cá nhân của máy đóng gói. Sau khi đổi prompt gốc của hệ thống, chạy `node scripts/update-default-catalog.js` để cập nhật bản mặc định.

Trong trình chỉnh sửa JSON, chọn nhóm dữ liệu để lọc theo loại, chọn tính năng và xem **Nơi dùng** cạnh thành phần/template. **Xem trước prompt theo tác vụ và kiểm tra token** ghép từ bản nháp, báo biến còn thiếu và kiểm tra tokenizer của model cục bộ đã đăng ký khi có ID model. Việc này không nạp model sinh ảnh. Kiến trúc chưa hỗ trợ hoặc dịch vụ AI chưa sẵn sàng được báo rõ; ứng dụng không đưa ra số token ước lượng.

Màn Prompt có ba phạm vi xuất: **Cấu hình prompt hệ thống**, **Thư viện cá nhân**, **Gói đầy đủ**. Có thể nhập tệp cấu hình đơn hoặc gói sau bước xem trước. Gói chỉ chứa cấu hình/thư viện, không kèm ảnh, logo hoặc model; tài nguyên được tham chiếu vẫn cần tồn tại ở máy nhận. Nhập hệ thống không sửa thư viện cá nhân. Các phạm vi nhập đều được kiểm tra toàn bộ rồi ghi nguyên tử vào một catalog, có bản sao lưu tại `workspace/backups/prompts/`. Tệp JSON đầy đủ bao gồm thư viện cá nhân; gói chỉ hệ thống không thay đổi thư viện cá nhân. Lịch sử chuyển dữ liệu trình duyệt được giữ theo máy hiện tại.

## Bắt đầu nhanh

### Xác nhận prompt trước khi chạy

Trước mỗi tác vụ có dùng prompt, Studio liệt kê mọi nội dung sẽ gửi tới model để kiểm tra, chỉnh sửa và xác nhận. Nội dung đã sửa chỉ dùng cho lần chạy đó. Xem [danh sách tác vụ, quy tắc và cách hoạt động](docs/PROMPT-CONFIRMATION.md).

### Biên soạn và kiểm chứng prompt

`promptQuality` trong catalog chứa cấu hình encoder/model, thứ tự các khối, vai trò và độ ưu tiên, quy tắc xung đột, bản nội dung cũ và bộ đối chiếu A/B. Chroma dùng T5; Klein và Qwen-Image dùng Qwen. Giới hạn chuỗi hiện được cấu hình ở 512 token và được kiểm tra cùng tokenizer thực tế; số này không có nghĩa là độ dài không giới hạn. Kiểm tra Qwen tính cả wrapper và phần token mà pipeline loại bỏ trước khi tạo embedding. Các API không cắt âm thầm nội dung prompt theo số ký tự; giới hạn vận chuyển dữ liệu được kiểm tra và báo lỗi riêng.

Trình ghép dùng chung bộ biên soạn với trợ lý phía server, giữ các khối khóa, bỏ khối trùng hoàn toàn và báo yêu cầu mâu thuẫn. Negative prompt chỉ được gửi khi model hỗ trợ. Nội dung thư viện cá nhân không bị viết lại. Các bản prompt trước khi nâng cấp được giữ trong `promptQuality.baseline` cùng bản sao lưu; trạng thái kiểm chứng hình ảnh được ghi riêng, không suy ra từ việc kiểm tra mã nguồn đạt.

Trong Prompt Builder, mục **Nội dung preset** cho phép chuyển giữa **V3 · đang kiểm chứng**, **V2 · bản mở rộng** và **Bản gốc**. Chuyển phiên bản chỉ cập nhật các khối chưa khóa. Negative prompt tự nhập được giữ nguyên; các nội dung tự điền có thể thay theo preset và khả năng của model.

Dùng `node scripts/upgrade-prompts-v3.js` để nâng catalog V2 lên V3. Ứng dụng lưu bản sao trước khi ghi. Chạy `node scripts/benchmark-prompt-quality.js --three-seeds` để so sánh V2 và V3 qua cùng compiler cho 5 preset, mỗi preset 3 seed. Thêm `--case product` để chỉ chạy ca sản phẩm. Bỏ `--three-seeds` để dùng một seed. Báo cáo V3 tại `workspace/diagnostics/prompt-quality-ab-v3/` có trang xem ẩn nhãn phiên bản và tệp khóa nhãn riêng. Chỉ ghi nhận một bản tốt hơn sau khi xem ảnh; đánh giá AI thiếu cấu trúc không được thay bằng điểm suy từ việc trùng từ khóa.

### Yêu cầu

- Windows và PowerShell.
- Node.js 24.15 trở lên.
- Python 3.10 cùng các thư viện AI cần thiết.
- Model đã được cài cục bộ cho những tính năng AI muốn sử dụng.
- GPU NVIDIA/CUDA được khuyến nghị cho các workflow sinh ảnh.

Nếu runtime không nằm ở vị trí mặc định, đặt `ATELIER_NODE` và `ATELIER_PYTHON` thành đường dẫn tương ứng trước khi khởi động.

### Khởi động

Mở PowerShell tại thư mục dự án rồi chạy:

```powershell
.\start-all.ps1
```

Hoặc nhấp đúp `open_app.bat`. Sau khi các dịch vụ sẵn sàng, mở [http://127.0.0.1:7860](http://127.0.0.1:7860).

Các lệnh hữu ích:

```powershell
# Chỉ chạy web/API cục bộ
.\start.ps1

# Chỉ chạy dịch vụ AI
.\start-ai.ps1

# Kiểm tra dịch vụ AI mà không khởi động lại
.\restart-ai.ps1 -CheckOnly
```

Nhật ký vận hành được ghi trong `workspace/logs`. Sau khi cập nhật mã, vào **Cài đặt và quản trị → Phiên bản & kết nối** để xem thành phần nào cần nạp lại.

## Tính năng chính

- **Chỉnh sửa thủ công:** cắt và bố cục ảnh, chỉnh màu, cọ và vùng chọn, ghép ảnh/logo/chữ, hoàn tác/làm lại, lưu phiên và xuất PNG/JPEG/WebP.
- **Tư thế & biểu cảm:** thay đổi nét mặt, hướng nhìn, góc đầu, tư thế, cử chỉ tay và tương tác giữa nhiều nhân vật.
- **Sửa chi tiết cơ thể:** chọn riêng từng phạm vi, tạo mask theo khớp xương, bảo vệ người khác và lọc phương án bằng kiểm tra giải phẫu; danh sách bộ phận, hình học mask và ngưỡng chất lượng có thể được thêm, sửa, xóa hoặc khôi phục mặc định trên giao diện.
- **Trang điểm AI:** áp dụng phong cách có sẵn hoặc tùy chỉnh, lấy màu từ ảnh tham chiếu, lưu phong cách cá nhân và so sánh nhiều phương án.
- **Cải thiện ảnh:** phóng lớn, khôi phục chi tiết, làm rõ khuôn mặt và xử lý ảnh chất lượng thấp.
- **Tạo ảnh mới:** sinh ảnh từ mô tả bằng model cục bộ và quản lý các phương án kết quả.
- **Mở rộng ảnh:** outpainting theo từng cạnh hoặc khung hình mới, kèm kiểm tra đường nối, chất liệu và vùng bảo vệ.
- **Xóa vật thể:** tạo hoặc tinh chỉnh mask, tái tạo nền và so sánh kết quả.
- **Thay trang phục:** dùng ảnh tham chiếu hoặc mô tả, hỗ trợ nhiều loại trang phục, bảo vệ danh tính và kiểm tra chất lượng tự động.
- **Trợ lý sáng tác:** viết yêu cầu bằng tiếng Việt, trợ lý chọn công cụ và điền thiết lập Studio; người dùng kiểm tra rồi tự bấm tạo ảnh. Cuộc trò chuyện không được lưu.
- **Tự động và hàng loạt:** xếp hàng nhiều ảnh, dừng/tiếp tục, duyệt từng kết quả và chạy lại có mục tiêu.
- **Quản trị cục bộ:** quản lý model, prompt, LoRA, benchmark, bản sao lưu và gói phát hành offline.

Kết quả AI luôn cần được người dùng duyệt. Các phép đo kỹ thuật giúp phát hiện lỗi nhưng không bảo đảm tuyệt đối về danh tính, bàn tay, chất liệu, chữ hoặc đường nối ảnh.

## Cách làm việc

1. Chọn ảnh từ **Thư viện** hoặc tải ảnh lên.
2. Chọn công cụ trong **Studio**.
3. Kiểm tra vùng tác động; dùng vùng bảo vệ cho các chi tiết phải giữ nguyên.
4. Tạo một hoặc nhiều phương án.
5. So sánh ở 100%, chọn kết quả chính hoặc chỉnh thiết lập và chạy lại.
6. Xuất ảnh hoặc chuyển kết quả sang một workflow khác.

Ảnh gốc được giữ riêng. Tác vụ đã hoàn tất, lịch sử chỉnh sửa và lựa chọn của người dùng được lưu trong `workspace`; đóng trang không làm mất kết quả đã được công bố.

## Kiến trúc

AI Atelier 3.0 tách giao diện, API, dịch vụ AI và lưu trữ thành các mô-đun độc lập:

| Khu vực | Vị trí | Vai trò |
| --- | --- | --- |
| Giao diện | `apps/web` | Giao diện Studio, trạng thái tính năng và stylesheet |
| API cục bộ | `apps/local-api` | Điều phối thư viện, tác vụ, model, prompt và quản trị |
| Dịch vụ AI | `services/ai` | Nạp model, khóa GPU, xử lý ảnh và thực thi tác vụ |
| Hợp đồng dùng chung | `packages/contracts` | Kiểu dữ liệu, loại tác vụ và trạng thái |
| Trình sửa ảnh | `packages/editor-core` | Mô hình tài liệu, vùng ảnh và xuất ảnh |
| Lưu trữ | `packages/storage` | Metadata SQLite, giao dịch, chuyển đổi và sao lưu |
| Runtime | `packages/runtime`, `scripts/runtime.ps1` | Phát hiện và cấu hình Node/Python |

`app/server.js` và `ai_service.py` là các điểm khởi động tương thích. Mã giao diện trong `app/public` được sinh từ `apps/web`; không chỉnh trực tiếp các tệp được sinh.

Các mô-đun Python nghiệp vụ chuẩn nằm trong `services/ai/features`, cấu hình
prompt nằm trong `services/ai/prompting`, và mã chất lượng nằm trong
`services/ai/quality`. Root chỉ giữ `ai_service.py` làm entrypoint ổn định. Quy ước chi tiết:
[Cấu trúc repository](docs/architecture/REPOSITORY-LAYOUT.md).

Mã Node.js phía máy chủ được chia thành `apps/local-api/domain`,
`repositories`, `queue` và `infrastructure`; `app/server.js` là entrypoint
tương thích duy nhất nằm trực tiếp trong `app/`.

Mã chuẩn không được import ngược qua các alias này. `services/ai` dùng import
đầy đủ `services.ai.*`; `apps/local-api` dùng trực tiếp `modules`, `services` và
`packages`.

Chi tiết: [Kiến trúc 3.0](docs/ARCHITECTURE-3.0.md).

## Phát triển

Cài dependency Node theo lockfile, sau đó dùng các lệnh chuẩn:

```powershell
pnpm install --frozen-lockfile
pnpm build
pnpm check
pnpm verify:layout
pnpm test
```

Sau khi sửa nguồn trong `apps/web`, chạy `pnpm build`. Kiểm tra bản web đã sinh mà không
sửa working tree bằng `pnpm verify:generated`. Dọn cache có thể tái tạo bằng
`pnpm clean:cache`; lệnh này không đụng tới model, workspace, trọng số, mẫu hoặc mã bên
thứ ba.

Sau khi thêm hoặc bớt nguồn Python, cập nhật manifest:

```powershell
node scripts/update-source-manifest.js
# Hoặc cập nhật cả manifest Python và API
pnpm update:manifests
```

Chạy một nhóm kiểm thử cụ thể:

```powershell
node scripts/run-tests.js --label <ten-nhom>
```

Một số kiểm tra nền tảng:

```powershell
node tests/modular-runtime.test.js
.\.venv-sam2\Scripts\python.exe tests\modular-runtime.test.py
.\.venv-sam2\Scripts\python.exe scripts\validate-samples.py
```

Các kiểm thử có thể dùng AI giả lập hoặc ảnh mẫu. Chúng không thay thế việc nghiệm thu trực quan bằng model và ảnh thực tế.

## Dữ liệu và model

- `workspace/` chứa metadata, tác vụ, đầu ra, nhật ký, chẩn đoán và bản sao lưu của người dùng.
- `models/` và `weights/` chứa checkpoint cục bộ.
- `samples/` chứa danh mục ảnh demo và dữ liệu kiểm thử có hồ sơ nguồn.
- `vendor/` chứa mã bên thứ ba; tuân thủ giấy phép đi kèm khi phân phối.

Không đưa ảnh người dùng, model, môi trường Python, báo cáo chẩn đoán hoặc bản sao lưu vào Git. Mỗi model có thể có điều khoản sử dụng khác nhau; hãy kiểm tra giấy phép trước khi đóng gói hoặc dùng cho mục đích thương mại.

## Chuyển đổi và sao lưu metadata

AI Atelier 3.0 dùng SQLite cho metadata vận hành. Chỉ chuyển đổi khi cả web và AI đã dừng và không còn tác vụ đang chạy:

```powershell
node scripts/migrate-metadata.js --action status
node scripts/migrate-metadata.js --action migrate
```

Trước khi quay lại phiên bản cũ hơn 3.0, xuất metadata về JSON:

```powershell
node scripts/migrate-metadata.js --action export
```

Không chỉ đổi mã nguồn về 2.x khi SQLite còn đang hoạt động. Xem quy trình đầy đủ tại [Vận hành và hoàn nguyên 3.0](docs/OPERATIONS-3.0.md).

## Phát hành offline

```powershell
# Tạo gói mã và tài nguyên
.\build-offline-release.ps1

# Tạo gói có kèm model
.\build-offline-release.ps1 -IncludeModels

# Kiểm tra checksum và cấu trúc gói
.\verify-offline-release.ps1 -ReleasePath <thu-muc-goi>

# Thử cài và khởi động trong thư mục sạch
.\test-clean-install.ps1 -ReleasePath <thu-muc-goi>
```

`install-offline.ps1`, `update-offline.ps1` và `rollback-offline.ps1` lần lượt dùng để cài đặt, nâng cấp và hoàn nguyên mà không ghi đè dữ liệu người dùng. Gói runtime Python riêng được chuẩn bị bằng `scripts/prepare-runtime.ps1` và cài offline bằng `scripts/setup-runtime.ps1`.

## Cấu trúc repository

```text
ai.atelier/
├── app/                 # Điểm khởi động tương thích và dịch vụ ứng dụng
├── apps/                # Web và API theo kiến trúc mô-đun
├── docs/                # Kiến trúc, vận hành và tài liệu tính năng
├── models/, weights/    # Model và trọng số cục bộ
├── packages/            # Hợp đồng, lưu trữ, runtime và editor core
├── samples/             # Ảnh demo, catalog và bộ kiểm thử
├── scripts/             # Thiết lập, kiểm tra, benchmark và phát hành
├── services/ai/         # Dịch vụ và tác vụ AI
├── tests/               # Kiểm thử Node, Python và PowerShell
├── themes/              # Hệ thống giao diện dùng chung
├── vendor/              # Mã nguồn bên thứ ba
├── workflows/           # Định nghĩa workflow có phiên bản
└── workspace/           # Dữ liệu vận hành cục bộ, không commit
```

## Tài liệu

- [Kiến trúc 3.0](docs/ARCHITECTURE-3.0.md)
- [Vận hành, chuyển dữ liệu và hoàn nguyên](docs/OPERATIONS-3.0.md)
- [Hướng dẫn trình sửa ảnh thủ công](docs/MANUAL-EDITOR.md)
- [Khả năng và giới hạn của model](docs/MODEL-CAPABILITIES.md)
- [Chất lượng thay trang phục](docs/TRYON-QUALITY.md)
- [Chất lượng xóa vật thể](docs/OBJECT-REMOVAL-QUALITY.md)
- [Chất lượng tạo ảnh mới](docs/NEW-IMAGE-QUALITY.md)
- [Chất lượng nền và outpainting](docs/BACKGROUND-QUALITY-2.6.md)
- [Kết quả nghiệm thu 2.7](docs/ACCEPTANCE-FIXES-2.7.md)

Các tài liệu `SPRINT-*` ghi lại quá trình phát triển và quyết định lịch sử; README này là điểm bắt đầu dành cho trạng thái hiện tại của dự án.
