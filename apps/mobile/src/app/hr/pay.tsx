import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { Alert, Card, EmptyState, ListRow, Segmented, T } from "@/components/ui";
import { problemMessage, type PayStatement } from "@/features/hr/api";
import { formatDate, formatHours, formatMoney, formatRange } from "@/features/hr/format";
import { HrScreen, PrototypeNote, Row, hrStyles } from "@/features/hr/hr-screen";
import { $api } from "@/lib/api";
import { colors, fonts, space } from "@/theme";

// My pay on mobile, the same as the web: pay stubs from simulated payroll (SCRUM-18) and the
// year's totals in T4 boxes (SCRUM-19). Only the signed-in employee's own pay.
export default function PayScreen() {
  const stubs = $api.useQuery("get", "/hr/pay-statements");
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(String(thisYear));
  const tax = $api.useQuery("get", "/hr/tax-summary", { params: { query: { year: Number(year) } } });
  const [openId, setOpenId] = useState<string>();
  const open = stubs.data?.find((s) => s.id === (openId ?? stubs.data?.[0]?.id));

  return (
    <HrScreen eyebrow="HR" title="My pay" backLabel="Home">
      {stubs.isPending ? (
        <T style={hrStyles.muted}>Loading…</T>
      ) : stubs.isError ? (
        <Alert tone="error" title="Couldn't load your pay" message={problemMessage(stubs.error)} />
      ) : stubs.data.length === 0 ? (
        <EmptyState area="hr" title="No pay stubs yet" body="A stub shows up here after payroll is run for a closed pay period." />
      ) : (
        <>
          {open ? <Stub stub={open} /> : null}
          <T variant="h2" style={styles.heading}>
            All pay stubs
          </T>
          <View style={hrStyles.rule}>
            {stubs.data.map((s) => (
              <ListRow
                key={s.id}
                title={`Paid ${formatDate(s.payDate)}`}
                subtitle={`${formatRange(s.periodStartsAt, s.periodEndsAt)} · ${formatMoney(s.grossCents)} gross`}
                right={<T style={s.id === open?.id ? styles.picked : styles.amount}>{formatMoney(s.netCents)}</T>}
                onPress={() => setOpenId(s.id)}
              />
            ))}
          </View>
        </>
      )}

      <T variant="h2" style={styles.heading}>
        Tax summary
      </T>
      <Segmented
        options={[String(thisYear), String(thisYear - 1)].map((y) => ({ value: y, label: y }))}
        value={year}
        onChange={setYear}
      />
      {tax.data ? (
        <Card accent="blue" style={hrStyles.card}>
          <T style={hrStyles.muted}>
            {tax.data.statements} pay {tax.data.statements === 1 ? "stub" : "stubs"} in {tax.data.year}, in the same boxes as a T4 slip.
          </T>
          <Row label="Box 14 · Employment income" value={formatMoney(tax.data.employmentIncomeCents)} />
          <Row label="Box 16 · CPP" value={formatMoney(tax.data.cppCents)} />
          <Row label="Box 18 · EI" value={formatMoney(tax.data.eiCents)} />
          <Row label="Box 22 · Income tax" value={formatMoney(tax.data.incomeTaxCents)} />
          <Row label="Box 24 · EI insurable" value={formatMoney(tax.data.eiInsurableCents)} />
          <Row label="Box 26 · CPP pensionable" value={formatMoney(tax.data.cppPensionableCents)} />
        </Card>
      ) : tax.isError ? (
        <Alert tone="error" title="Couldn't load your tax summary" message={problemMessage(tax.error)} />
      ) : (
        <T style={hrStyles.muted}>Loading…</T>
      )}
      <PrototypeNote>Pay is simulated from your timecard. Deductions are estimates, not real payroll.</PrototypeNote>
    </HrScreen>
  );
}

function Stub({ stub }: { stub: PayStatement }) {
  const regular = Math.round(stub.regularHours * stub.hourlyRateCents);
  return (
    <Card accent="yellow" style={hrStyles.card}>
      <T variant="label">Pay stub · paid {formatDate(stub.payDate)}</T>
      <T style={hrStyles.muted}>Pay period {formatRange(stub.periodStartsAt, stub.periodEndsAt)}</T>
      <Row label={`Regular ${formatHours(stub.regularHours)} × ${formatMoney(stub.hourlyRateCents)}`} value={formatMoney(regular)} />
      {stub.overtimeHours > 0 ? (
        <Row label={`Overtime ${formatHours(stub.overtimeHours)} × 1.5`} value={formatMoney(stub.grossCents - regular)} />
      ) : null}
      <Row label="Gross pay" value={formatMoney(stub.grossCents)} />
      <Row label="CPP" value={`−${formatMoney(stub.cppCents)}`} />
      <Row label="EI" value={`−${formatMoney(stub.eiCents)}`} />
      <Row label="Income tax" value={`−${formatMoney(stub.incomeTaxCents)}`} />
      <View style={styles.net}>
        <T style={styles.netLabel}>Net pay</T>
        <T style={styles.netValue}>{formatMoney(stub.netCents)}</T>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  heading: { marginTop: space[4] },
  net: { flexDirection: "row", justifyContent: "space-between", paddingTop: space[2], borderTopWidth: 3, borderTopColor: colors.ink },
  amount: { fontFamily: fonts.bold },
  picked: { fontFamily: fonts.bold, color: colors.blue },
  netLabel: { fontFamily: fonts.bold, fontSize: 18 },
  netValue: { fontFamily: fonts.bold, fontSize: 18 },
});
