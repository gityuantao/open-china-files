#!/bin/bash
# 生成站内中文字体：Noto Serif CJK SC（OFL 1.1，无保留字体名）裁到 GB2312，再补公文日期用的「〇」和发票金额前的圈叉号。
# 用法：scripts/build-font.sh <NotoSerifCJKsc-Regular.otf>
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
chars="$(mktemp)"
python3 - "$chars" <<'PY'
import sys
chars = {chr(c) for c in range(0x20, 0x7F)}
chars |= set("〇ⓧⓍ⊗㊣㎡㎏㎜㎝㎞①②③④⑤⑥⑦⑧⑨⑩√×÷°℃￥€$¥©®™•·—…‘’“”【】《》〈〉「」『』～﹏⁄№→←↑↓★☆■□▲△◆◇○●※§¶†‡‰′″")
for hi in range(0xA1, 0xFF):
    for lo in range(0xA1, 0xFF):
        try:
            chars.add(bytes([hi, lo]).decode("gb2312"))
        except UnicodeDecodeError:
            pass
open(sys.argv[1], "w", encoding="utf-8").write("".join(sorted(chars)))
PY
uvx --from fonttools pyftsubset "$1" --text-file="$chars" --output-file="$here/src/assets/NotoSerifSC-GB2312.otf" \
  --layout-features= --drop-tables+=GSUB,GPOS,GDEF,DSIG --name-IDs='0,1,3,4,6,13,14' --name-languages='*' --notdef-outline
rm -f "$chars"
# 大字库：HN、C8 论文转 PDF 时缺一个字就会整份失败，所以带上全部基本汉字、希腊和西里尔字母、数学符号。约 9 MB，只在需要时下载。
uvx --from fonttools pyftsubset "$1" --unicodes="20-7E,A0-24F,2B0-52F,1E00-33FF,4E00-9FFF,F900-FAFF,FE30-FE4F,FF00-FFEF" --output-file="$here/src/assets/NotoSerifSC-Wide.otf" \
  --layout-features= --drop-tables+=GSUB,GPOS,GDEF,DSIG,VORG,vhea,vmtx --name-IDs='0,1,3,4,6,13,14' --name-languages='*' --notdef-outline
