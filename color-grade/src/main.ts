import { Plugin } from "marin";
import { applyGrade, buildGrade, readGradeSettings, type GradeSettings, type PreparedGrade } from "./grade";

export default class ColorGrade extends Plugin {
  private grade: PreparedGrade = buildGrade(readGradeSettings(null));

  onload(): void {
    this.applySettings(this.settings as GradeSettings);
    this.addProcessor({
      id: "grade",
      name: "色調補正",
      description: "明るさ・コントラスト・彩度・色温度・ガンマを整えます",
      format: "rgb8",
      process: (frame) => {
        applyGrade(frame, this.grade);
      },
    });
  }

  onSettingsChange(settings: GradeSettings): void {
    this.applySettings(settings);
  }

  private applySettings(settings: GradeSettings): void {
    this.grade = buildGrade(readGradeSettings(settings));
  }
}
