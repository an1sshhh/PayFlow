const mongoose=require('mongoose');

const emailSchema=new mongoose.Schema({
         tmp_code:{
            type:String,required:true,max:100,unique:true
        },
        tmp_desc:{
            type:String
        },
        subject:{
            type:String
        },
        tmp_template:{
            type:String
        }},{timestamps: true });

module.exports=mongoose.model("email_template",emailSchema)