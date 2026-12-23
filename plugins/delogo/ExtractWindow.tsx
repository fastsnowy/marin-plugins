import { host, mount } from "nsh";
import { Marin } from "@marin/host";
import { ExtractStudio } from "./src/ExtractStudio";

Marin.attach(host.params.marin as string);

mount(() => <ExtractStudio mode="window" />);
