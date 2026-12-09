# SlideSOS Windows 本地 PDF 转换助手

这个助手让 SlideSOS 在 Windows 上调用 LibreOffice Impress，将当前 `.ppt` 或 `.pptx` 转成 PDF 并在阅读器中打开。使用浏览器内置课件预览可以跳过安装。

## 安装

1. 安装桌面版 LibreOffice（包含 Impress），选择 Windows 默认安装位置 `Program Files\LibreOffice` 或 `Program Files (x86)\LibreOffice`。先在浏览器中安装 SlideSOS。
2. 将 `slidesos-windows-helper.zip` 完整解压，在包含 `install.ps1` 的文件夹打开 Windows PowerShell。脚本用 Windows .NET Framework 4.x 自带的 `csc.exe` 编译助手。
3. 根据浏览器运行下方一条命令。Chrome 和 Edge 的扩展 ID 可在 `chrome://extensions` 或 `edge://extensions` 的 SlideSOS 详情中复制。请将示例占位符替换为完整的 32 位小写字母 ID。Firefox 使用项目固定 ID。

```powershell
.\install.ps1 -Browser Chrome -ExtensionId YOUR_EXTENSION_ID
.\install.ps1 -Browser Edge -ExtensionId YOUR_EXTENSION_ID
.\install.ps1 -Browser Firefox
```

4. 在 SlideSOS 中打开 PPT 或 PPTX，点击「用 PDF 版式查看」。首次使用时按浏览器提示允许扩展与本机应用通信。文件内容通过本地通道交给助手，转换所得 PDF 通过同一通道返回。

## 更新与卸载

更新时，解压新版助手并重新运行对应浏览器的安装命令。移动已解压的 Chrome 或 Edge 扩展后，若扩展 ID 改变，使用新的 ID 再运行一次。每个浏览器独立安装到 `%LOCALAPPDATA%\SlideSOS\NativeHost` 下的子目录，注册在当前用户的 `HKCU\Software`，无需管理员权限。

在安装包目录中运行对应卸载命令。

```powershell
.\install.ps1 -Browser Chrome -Uninstall
.\install.ps1 -Browser Edge -Uninstall
.\install.ps1 -Browser Firefox -Uninstall
```

## 排查

- 提示找不到助手时，检查安装命令所选浏览器、扩展 ID 和脚本运行结果。提示找不到 LibreOffice 时，检查默认安装目录下是否有 `program\soffice.com`。
- 若 PowerShell 限制执行下载的脚本，在确认安装包来源后按所在设备的脚本执行策略操作，或使用阅读器中的手动导出 PDF 入口。
- 输入和输出各支持最大 128 MiB。版式由本机 LibreOffice 与已安装字体决定。
- 开发调试可执行 `.\build.ps1 -OutputPath .\Converter.exe` 仅编译。安装和卸载命令加上 `-WhatIf` 可预览将修改的注册项。
