**realtime：当日24時まで計算する場合**

翌朝予約を明示しない従来入力では、残すSOC目標は

\[
E_{\mathrm{reserve}}
=E_{\min}
+\max(0,N_{\mathrm{日次FCR}}-N_{\mathrm{当日FCR}})
\frac{e_{\mathrm{FCR/30分}}}{\eta_{\mathrm{放電}}}
\]

翌朝の予約を明示する入力では、次に置き換わります。

\[
E_{\mathrm{reserve}}
=E_{\min}
+N_{\mathrm{翌朝の通常FCR予約}}
\frac{e_{\mathrm{FCR/30分}}}{\eta_{\mathrm{放電}}}
\]

ただし制約は **\(SOC_{24時}+不足量\ge E_{\mathrm{reserve}}\)**。

翌朝まで計算期間に含める場合は、**翌朝のSPOT開始時点でSOCを \(E_{\min}\) に近づける**形です。

**SPOT入札側**

| 入力方式 | 終端SOC目標 | FCRの扱い |
|---|---|---|
| 従来入力 | \(E_{\min}+N_{\mathrm{日次FCR}}\times e/\eta\) | 指定時間帯だけSPOT入札可 |
| 予約プランあり | \(E_{\min}\) | 予約コマのSPOT入札を禁止し、FCR出力を電力収支へ組み込む |
