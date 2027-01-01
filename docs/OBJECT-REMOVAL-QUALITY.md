# Kiểm chứng chất lượng xóa vật thể

Luồng phục hồi nền dùng `services/ai/features/object_removal/service.py`. Các thay đổi tập trung vào việc xóa vật thể thông thường và giữ nguyên phần ảnh ngoài vùng được phép chỉnh sửa.

## Xử lý ảnh

- Chuẩn hóa chiều EXIF trước khi chọn và xử lý vật thể.
- Chuyển hộp nhận diện YOLO-World qua SAM; không âm thầm thay mask phân đoạn lỗi bằng hình chữ nhật.
- Trừ vùng bảo vệ trước khi mở rộng mask. Mask tạo ảnh lấy thêm ngữ cảnh; mask ghép quyết định chính xác pixel nào được phép thay đổi.
- Nhóm các crop có phần ngữ cảnh chồng nhau, xử lý tối đa 8 nhóm; nếu vượt giới hạn thì dùng một crop bao tất cả vùng chọn.
- Crop từ ảnh gốc, giữ tỷ lệ, thêm đệm đến bội số 64; khôi phục về đúng tọa độ nguồn sau khi sinh ảnh. Mask thu nhỏ giữ các vùng mảnh.
- Làm sạch phần ảnh trong mask bằng phép lấp cục bộ trước khi đưa vào model để giảm việc tái sinh màu và hình dạng của vật thể cũ. Đây chỉ là khởi tạo đầu vào; model vẫn tạo nội dung cuối.
- Thay hoàn toàn lõi vật thể, hòa trộn ra ngoài và khôi phục nguyên pixel vùng bảo vệ. Không dùng tăng nét hoặc kiểm tra đường may mặc định cho phục hồi nền.

## Thông số và đánh giá

Giá trị người dùng nhập ưu tiên hơn profile. Guidance cho FLUX là 1–50; các họ còn lại 1–12. Steps là 4–60; quy tắc số bước khử nhiễu hiệu dụng vẫn được áp dụng và ghi lại trong metadata. Giao diện cập nhật đúng giới hạn theo model và giữ giá trị sửa tay khi làm mới danh sách.

Chênh lệch pixel chỉ phát hiện ảnh gần như không đổi. Trạng thái kiểm tra phân biệt: chưa xác minh, còn phát hiện vật thể, không còn phát hiện vật thể, ảnh gần như không đổi và lỗi bảo toàn vùng ngoài mask. Bộ nhận diện phải có bằng chứng ở ảnh gốc trước khi xác nhận vật thể biến mất. Điểm biên chỉ dùng xếp hạng giữa các ứng viên cùng mức kiểm chứng; không chứng minh nền tự nhiên.

Lượt thử lại giữ nguyên prompt đã xác nhận và thông số thực chạy, đổi seed. Trường hợp chưa xác minh do thiếu nhận diện không tự tiêu tốn lượt thử lại. Hủy tác vụ được kiểm tra trong từng crop và từng bước sinh ảnh. Model đã chọn được giữ nguyên.

## Bộ thử có nền chuẩn

`scripts/benchmark-object-removal.py` tạo 40 ca tổng hợp: 5 nhóm nền × 8 tình huống. Mỗi ca có ảnh đầu vào, mask và nền sạch. Các tình huống gồm vật thể nhỏ, sát mép, dây mảnh, bóng đổ, ít tương phản, nhiều vùng và ảnh độ phân giải cao. Đây là bộ kiểm tra kỹ thuật, không phải benchmark ảnh chụp thực tế.

```powershell
.\.venv-sam2\Scripts\python.exe scripts/benchmark-object-removal.py --prepare-only
.\.venv-sam2\Scripts\python.exe scripts/benchmark-object-removal.py --model sdxl-inpaint-base-0.1
.\.venv-sam2\Scripts\python.exe scripts/benchmark-object-removal.py --model flux-1-fill-dev --limit 8
.\.venv-sam2\Scripts\python.exe scripts/report-object-removal.py
```

`--limit` chọn mẫu trải đều trong 40 ca. Mặc định chạy 24 bước, độ phân giải AI 512; dùng `--steps 40 --resolution 1024 --output workspace/diagnostics/object-removal-high-resolution` để đo cấu hình cao hơn. `--guidance` hỗ trợ thử nghiệm thông số riêng; dùng một thư mục `--output` riêng cho mỗi cấu hình. Báo cáo đã có được bỏ qua; `--force` chạy lại và ghi đè báo cáo của ca đó.

Không coi số ca giảm MAE là tỷ lệ xóa thành công. Khi so sánh model, chỉ dùng các ca cả hai đã chạy và cùng ảnh, mask, seed, độ phân giải, số bước. Giá trị strength và guidance theo từng họ model được ghi rõ. Thời gian bao gồm xử lý, lưu tệp và lần nạp model nếu có; số liệu 512 px không dự báo trực tiếp thời gian 1024 px.

Tiêu chí kiểm chứng kỹ thuật: không thay đổi pixel ngoài vùng ghép; không rò qua vùng bảo vệ; không đưa màu vật thể cũ trở lại khi model đã cung cấp nền sạch; xử lý đúng vật thể mảnh, nhiều vùng, hủy và retry; không tự xác nhận thành công khi thiếu dữ liệu. Đánh giá ảnh thực tế vẫn cần xem độ tự nhiên của nền, đường thẳng, hoa văn và bóng đổ.

## Tệp kết quả

- `workspace/diagnostics/object-removal-tests.json`: kết quả các bài kiểm thử.
- `workspace/diagnostics/object-removal-benchmark/summary.json`: thống kê các ca đã chạy.
- `workspace/diagnostics/object-removal-benchmark/report.html`: ảnh đầu vào, vùng chọn, kết quả từng model và nền chuẩn.
- `workspace/backups/object-removal-20261022`: bản sao các tệp hiện có trước đợt sửa.

## Kết quả kiểm chứng ngày 22/10/2026

33/33 bài kiểm thử đạt. Đã chạy thật trên GPU: 40 ca SDXL và 8 ca FLUX trải đều trong bộ mẫu; cả 48 đầu ra giữ nguyên pixel ngoài vùng ghép. Có 37/40 ca SDXL và 7/8 ca FLUX giảm sai lệch với nền chuẩn. Đây không phải tỷ lệ xóa thành công: một số ảnh vẫn có vệt màu hoặc chi tiết thừa. Trong 8 ca chung, FLUX có MAE thấp hơn ở 5 ca, SDXL ở 3 ca.

Kiểm tra dịch vụ thực ở 1024 px, 40 bước được lưu tại `workspace/diagnostics/object-removal-live-smoke.json`. Chạy lại bằng `scripts/smoke-object-removal.py`; script yêu cầu dịch vụ đã nạp đúng bản mã hiện tại. Hai biến môi trường `AI_IMAGE_PORT` và `AI_SEGMENT_PORT` chọn cổng máy chủ web và AI, mặc định 7860/7861.

Bản mới đang phục vụ ở `http://127.0.0.1:17860`, dùng dịch vụ AI ở cổng 17861. Việc dừng dịch vụ cũ để khởi động lại đã bị cơ chế phê duyệt tự động chặn (`blocked by policy`), nên phiên 7860/7861 được giữ nguyên. Sau khi người dùng tự khởi động lại phiên gốc, mã mới trên ổ đĩa sẽ được nạp ở cổng gốc.

## Thiết lập riêng cho đồ vật

Khi loại vật thể là đồ vật (dây điện, đồ trên bàn, nội thất, vật ngoài trời, chữ thừa, rác, hoặc Tùy chỉnh có ghi tên vật) và cách lấp là Phục hồi nền, Studio dùng một cách xóa riêng:

- Trước khi xóa, `POST /api/object-region` nới vùng chọn thêm khoảng 3% kích thước vật và lấy cả bóng đổ bắt đầu từ vật đó. Vùng mới hiện màu đỏ, hoàn tác được. Nếu bạn sửa hoặc hoàn tác vùng này, lần chạy sau giữ nguyên vùng của bạn. Bỏ chọn "Khi xóa đồ vật, tự nới vùng và lấy cả bóng đổ" hoặc bật "Chỉ ghép trong vùng tô" để không nới.
- Phần bảo vệ trang phục tắt trong lượt chạy đó. Nó giữ mọi cạnh sát vùng chọn, nên cũng giữ viền của đồ vật và khiến model vẽ lại vật.
- PowerPaint chỉ nhận câu `empty scene blur`, phần cần tránh để trống. Hộp xác nhận hiện đúng câu này và vẫn sửa được. Câu mặc định nằm trong nhóm "Xóa đồ vật" ở màn Prompt. Các model khác giữ nguyên prompt.

Người và trang phục không dùng cách này. Loại trang phục, phụ kiện, giày dép, ma-nơ-canh, người thừa và Tùy chỉnh chưa ghi tên đều gửi yêu cầu như trước. Ngoài ra dịch vụ tìm người trong ảnh: nếu vùng chọn chạm vào người hoặc bàn tay, vùng không được nới, phần bảo vệ trang phục vẫn bật và prompt không đổi. Nếu chỉ bóng đổ lan tới một người, bóng đó được để nguyên. Dịch vụ cũng tự kiểm tra lại loại vật thể, không chỉ dựa vào đánh dấu của giao diện.

Giới hạn: bóng đổ do Grounding DINO và SAM ước tính, có thể thiếu bóng mờ hoặc lấy thừa bóng của cửa sổ trên cùng mặt bàn. Nhận diện người thiên về phía an toàn, nên đôi khi một tấm vải hoặc đồ vật bị coi là người và dùng cách cũ. Kiểm tra sau khi xóa chỉ tìm đúng tên vật đã nhập, nên có thể cho qua ảnh mà model vẽ một vật khác vào chỗ trống; hãy xem ảnh trước khi chọn.

## Bảo toàn cấu trúc trang phục

Giao diện Xóa vật thể gửi `garmentStructure` gồm `enabled`, `level` (light, balanced, high), `seams`, `contours`, `repair` và `preview`. Mặc định giao diện bật mức Cân bằng. Yêu cầu API cũ không gửi tùy chọn này giữ nguyên hành vi. Vùng Giữ nguyên luôn được ưu tiên.

OpenCV phát hiện cạnh và đoạn thẳng trên vùng ảnh gốc quanh mask. Mức Cân bằng tăng lên Cao khi có cụm cạnh sát vùng tô. Với Tái tạo vùng người, Cân bằng và Cao còn bảo vệ dải màu liên tục có đường nét nối ra ngoài vùng tô. Nếu cần xóa sát mép, chọn Nhẹ để giữ nguyên phần đã tô. Phục hồi nền và Tiếp tục bề mặt chỉ tự bảo vệ ngoài phần tô. Phương pháp này có thể nhận nhầm cạnh nền hoặc bỏ sót vải ít tương phản.

Bộ nối chỉ xử lý khoảng trống ngắn có hai đầu khớp nhau. Giới hạn của ba mức lần lượt là 16, 26 và 40 px theo ảnh gốc. Tắt tự động nối để chỉ đo sai số. Trong kết quả, xanh lá đánh dấu vùng tự bảo vệ, vàng đánh dấu đường nối dự kiến. Ảnh minh họa tách riêng khỏi ảnh xuất.

Xem `removalChecks[].garmentStructure` trong metadata để kiểm tra số pixel bảo vệ, số đoạn được kiểm tra và sai số màu trước và sau khi nối. Sai số trống khi thiếu hai đầu đối chiếu. Xếp hạng ưu tiên trạng thái kiểm chứng và bảo toàn vùng ngoài trước sai số đường nối.

## Xóa vật thể V3.0–V3.2

### Chọn và chỉnh vùng

- Chọn **Nhấp để chọn** rồi nhấp để thay vùng bằng SAM, Shift để thêm hoặc Alt để bớt. Khi tắt công cụ này, Alt lại dùng để kéo ảnh. **Khoanh vùng** tạo vùng chữ nhật trực tiếp. Nhấn Esc để thoát, Ctrl + Z để hoàn tác vùng và giữ Space ngoài ô nhập để xem ảnh gốc.
- **Tìm theo tên** nhận một số tên, màu, vị trí trái và phải bằng tiếng Việt cùng tên tiếng Anh. Ví dụ “túi xách đỏ bên trái” hoặc “kính và dây đeo”. Bộ chuyển từ khóa chạy cục bộ. Các yêu cầu phức tạp về độ sâu, số lượng hay đối tượng cần giữ phải chọn lại từ danh sách. Di chuột lên kết quả nhận diện để xem vùng vàng trước khi áp dụng.
- **Tìm vùng cần giữ** dùng bộ nhận diện đang chọn. Kiểm tra các vùng đề xuất trước khi áp dụng **Giữ nguyên vùng này**. Tô bổ sung bằng cọ khi nhận diện thiếu. Vùng xanh được ưu tiên khi giao với vùng đỏ. Nút kiểm tra hiển thị phần giao màu vàng và khung ngữ cảnh ước tính. Khung này không phải giới hạn ghép cuối cùng.
- Mỗi ảnh có tối đa 24 lớp tạm. Chọn **Chỉnh**, tô hoặc bớt rồi **Cập nhật** để sửa một lớp. Khóa ngăn ghi đè và bỏ lớp. Đánh dấu các lớp rồi chọn gộp, bớt hoặc giữ nguyên để thay đổi vùng trên canvas. Hoàn tác khôi phục canvas. Lớp tạm được xóa khi nạp lại ảnh hoặc đặt lại phiên.
- **Làm sạch vùng** lấp lỗ một pixel và loại điểm cô lập. **Gợi ý phản chiếu phía dưới** tìm cạnh có hướng tương đồng trong khoảng 512 px dưới đáy vật thể. Dùng trên một vật thể mỗi lần. Kiểm tra lớp tím, tô kín nếu cần và gộp thủ công. Gợi ý có thể sai với mặt nghiêng hoặc vật thể không có phản chiếu.

### Phục hồi nền

Chọn bề mặt trước khi tạo ảnh. Tự động dùng độ dày vùng chọn và đường thẳng lân cận để phân biệt vật mảnh, hình học và cảnh thông thường. Chọn mặt bàn hoặc vải thủ công để dùng xử lý chuyên biệt. Khi bật nối cấu trúc, chế độ kiến trúc cho phép nối khoảng trống 64 px ở mức cân bằng và 96 px ở mức cao nếu hai đầu khớp. Vải bật phục hồi kết cấu. Vật mảnh giới hạn phần mở rộng vùng ghép mặc định ở 2 px. Bề mặt hiệu dụng được ghi trong metadata.maskCleanup.surface.

Xóa viền và xử lý bóng tiếp xúc mặc định tắt. Khi bật, các model phục hồi nền có thể mở rộng phạm vi chỉnh sửa như mô tả trên giao diện. Phép sửa bóng chỉ áp dụng trên bề mặt sáng có đủ bằng chứng hai bên. Kiểm tra editable_mask.png và protected_mask.png của lượt chạy để đối chiếu phạm vi cuối. Công cụ model, LoRA, tinh chỉnh mặt và cấu trúc nằm trong Thiết lập nâng cao.

### Kiểm tra cục bộ

Chạy các lệnh sau từ thư mục gốc. Các bài Python dùng CPU và bộ dự đoán mô phỏng ở các bước cần model.

```powershell
node --test tests/removal-tools.test.js tests/ai-region-tools.test.js tests/protection-provenance.test.js
.\.venv-sam2\Scripts\python.exe tests/object-mask-refinement.test.py
.\.venv-sam2\Scripts\python.exe tests/removal-surface.test.py
.\.venv-sam2\Scripts\python.exe tests/object-removal.test.py
node scripts/verify-generated.js
```

Nếu dịch vụ AI đã chạy từ trước khi cập nhật, dùng .\restart-ai.ps1 khi hàng đợi rảnh rồi tải lại Studio. Các kiểm thử CPU không xác nhận độ tự nhiên của ảnh do model thực tạo.

## Xóa vật thể V3.3–V3.6

### Chọn phương pháp và tài nguyên

- **Giữ model đã chọn** là mặc định. **Tự động** dùng OpenCV Telea cho một vùng nhỏ hoặc mảnh trên nền đều khi chỉ tạo một ảnh và không có mô tả riêng, điều chỉnh prompt hay LoRA. Các trường hợp khác dùng model đã chọn. **OpenCV** luôn tạo một ảnh trên CPU, bỏ qua prompt, LoRA và thử lại. Chỉ dùng cho phục hồi nền. Không tải thêm model.
- Bật **Giảm độ phân giải AI khi VRAM thấp** để giới hạn cạnh vùng AI ở 512 px khi còn dưới 3 GiB hoặc 768 px khi còn dưới 6 GiB, tính cả bộ nhớ đệm có thể dùng lại. Khi gặp lỗi cấp phát CUDA ở bước sinh ảnh, thử lại một lần ở mức thấp hơn nếu còn có thể giảm. Tùy chọn này không xử lý lỗi không đủ bộ nhớ để nạp model.
- Chia vùng chạy tối đa 16 ô mỗi phương án với 1/8 cạnh dành cho ngữ cảnh mỗi phía. Chỉ dùng phần giữa của ô. Vùng quá lớn hoặc thiếu điểm ảnh lân cận có thể quay về cách thu nhỏ ban đầu. Nên soát đường nối ở 100%. Ảnh cuối giữ kích thước nguồn.
- Giới hạn thử lại từ 0 đến 2 lượt bổ sung cho cả tác vụ. Mặc định trên Studio chỉ thay seed. Khi cho phép điều chỉnh theo lỗi, chỉ đổi ngữ cảnh và độ rộng vùng tạo ảnh, giữ nguyên vùng ghép, model và prompt đã xác nhận. Không thử lại chỉ vì thiếu bằng chứng nhận diện.

### Xem và sửa kết quả

Điểm kỹ thuật tổng hợp tín hiệu nhận diện (30), tương đồng với nền lân cận (20), đường nối (15), biên (10), màu (10), kết cấu (10) và vùng tối (5). Thiếu phép đo nào thì loại trọng số đó khỏi mẫu số. Điểm cao vẫn có thể gặp nền sai hoặc chi tiết tái sinh. Trạng thái nhận diện và phần trăm trọng số có dữ liệu được hiển thị riêng. Vùng nghi vấn là gợi ý từ hộp nhận diện hoặc điểm bất thường, cần xem lại trước khi chạy.

Trong bảng kết quả, mở **So sánh và soi chi tiết** để đối chiếu với ảnh nguồn hoặc phương án cùng nguồn. Có thể xem song song, phóng to và kéo đồng bộ, xem sai khác màu nhân bốn hoặc khung nghi vấn. **Sửa riêng vùng nghi vấn** tạo ảnh nguồn mới từ phương án đang xem, lấy phần giao với vùng ghép cũ, phục hồi vùng bảo vệ và bật ghép nghiêm ngặt. Không có khung thì tô lại bằng tay. Ảnh gốc và kết quả trước đó vẫn còn nguyên.

Lịch sử trên trình duyệt lưu tối đa 120 mục, ưu tiên ảnh yêu thích. Ảnh, mask và metadata nằm trong workspace/outputs. Lịch sử sẽ mất liên kết khi di chuyển tệp, xóa dữ liệu trình duyệt hoặc đổi địa chỉ Studio. Tệp metadata.json có phương pháp thực chạy, thời gian, điều chỉnh VRAM và điểm từng phương án.

### Kiểm thử và đóng gói

Chạy từ thư mục dự án bằng PowerShell.

```powershell
.\.venv-sam2\Scripts\python.exe tests/removal-workflow.test.py
.\.venv-sam2\Scripts\python.exe tests/object-removal.test.py
.\.venv-sam2\Scripts\python.exe scripts/benchmark-removal-cpu.py
.\.venv-sam2\Scripts\python.exe scripts/benchmark-object-removal.py --limit 8 --resolution 768 --tiles --adaptive-memory --output workspace/diagnostics/removal-gpu-v36
.\.venv-sam2\Scripts\python.exe scripts/report-object-removal.py --output workspace/diagnostics/removal-gpu-v36
.\build-offline-release.ps1 -ExcludeReferences -IncludeSampleTests
```

Benchmark CPU đo riêng OpenCV trên 40 nền tổng hợp và 160 vùng che nhân tạo phủ lên ảnh demo. Thời gian chỉ tính phép lấp cục bộ. Báo cáo nằm ở workspace/diagnostics/removal-v36-cpu/summary.json. Benchmark GPU chạy riêng khi GPU rảnh. Gói phát hành không kèm trọng số nếu không dùng IncludeModels. Tùy chọn ExcludeReferences bỏ thư mục ảnh tham chiếu và hồ sơ tham chiếu cá nhân.
