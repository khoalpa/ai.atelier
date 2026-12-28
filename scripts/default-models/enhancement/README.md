# Model cải thiện ảnh

- Model: RealESRGAN_x2plus, RRDBNet 23 blocks, scale 2.
- Nguồn chính thức: https://github.com/xinntao/Real-ESRGAN
- Checkpoint: https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth
- SHA-256: `49fafd45f8fd7aa8d31ab2a22d14d91b536c34494a5cfe31eb5d89c2fa266abb`
- Kích thước: 67.061.725 byte.
- Giấy phép: BSD-3-Clause, xem `LICENSE.txt`.

Chuẩn bị bằng `scripts/setup-enhancement.ps1`; suy luận chỉ đọc tệp local, xác minh checksum và nạp trọng số với `weights_only=True`. Không tự tải model khi xử lý ảnh.
