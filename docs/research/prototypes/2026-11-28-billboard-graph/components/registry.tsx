import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Button } from "./button"
import { Badge } from "./badge"
import { Sheet, SheetHeader, SheetTitle } from "./sheet"
import { Card, CardHeader, CardContent, CardTitle } from "./card"
import { Input } from "./input"
import { NativeSelect } from "./native-select"

const controls = {
  outline: <Button variant="outline" size="sm" />,
  ghost: <Button variant="ghost" size="sm" />,
  title: <Button variant="link" size="sm" className="h-auto min-w-0 justify-start whitespace-normal text-left" />,
  icon: <Button variant="ghost" size="icon-sm" />,
  navigation: <Button asChild variant="ghost" size="sm"><a /></Button>,
  label: <Badge variant="outline" />,
  state: <Badge />,
  card: <Card className="gap-0 rounded-md py-0 shadow-none" />,
  cardHeader: <CardHeader className="flex flex-row items-center" />,
  cardContent: <CardContent />,
  cardTitle: <CardTitle />,
  sheetHeader: <SheetHeader className="flex-row items-start gap-2 p-0" />,
  sheetTitle: <Sheet><SheetTitle asChild><h1 /></SheetTitle></Sheet>,
  input: <Input />,
  select: <NativeSelect size="sm" />,
}

export default Object.fromEntries(Object.entries(controls).map(([name, control]) =>
  [name, renderToStaticMarkup(control)]
))
